import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const lab = require("../../electron/sandbox-lab.cjs");

let root = "";
let source = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-sandbox-"));
  source = fs.mkdtempSync(path.join(os.tmpdir(), "friday-source-"));
  fs.writeFileSync(path.join(source, "package.json"), JSON.stringify({ name: "friday" }), "utf8");
  fs.mkdirSync(path.join(source, "src"), { recursive: true });
  fs.writeFileSync(path.join(source, "src", "a.ts"), "export const a = 1;\n", "utf8");
});

afterEach(() => {
  for (const dir of [root, source]) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* temp dir */
    }
  }
});

describe("sandbox lab isolation", () => {
  it("keeps every path inside the project folder", () => {
    const base = path.join(root, "sandbox", "projects", "p1");
    expect(() => lab.safeJoin(base, "../../escape.txt")).toThrow();
    expect(lab.safeJoin(base, "src/x.ts")).toBe(path.join(base, "src", "x.ts"));
  });

  it("creates, lists and persists projects across reloads", () => {
    const created = lab.createProject(root, { name: "My Test", template: "node" });
    expect(created.ok).toBe(true);
    expect(fs.existsSync(path.join(created.project.dir, "index.mjs"))).toBe(true);

    const listed = lab.listProjects(root);
    expect(listed.projects.map((p: { id: string }) => p.id)).toContain(created.project.id);

    // A fresh read of the registry (simulating a restart) still sees it.
    const registry = JSON.parse(
      fs.readFileSync(path.join(root, "sandbox", "projects.json"), "utf8"),
    );
    expect(registry).toHaveLength(1);
  });

  it("edits files only inside the sandbox", () => {
    const { project } = lab.createProject(root, { name: "edit", template: "blank" });
    expect(lab.writeFile(root, project.id, "src/new.ts", "export const x = 2;").ok).toBe(true);
    expect(lab.readFile(root, project.id, "src/new.ts").content).toContain("x = 2");
    expect(lab.writeFile(root, project.id, "../../outside.ts", "nope").ok).toBe(false);
  });
});

describe("sandbox lab approval flow", () => {
  it("previews exact changes without touching the source", () => {
    const { project } = lab.createProject(root, { name: "diff", template: "blank" });
    lab.writeFile(root, project.id, "src/a.ts", "export const a = 2;\n");
    lab.writeFile(root, project.id, "src/b.ts", "export const b = 3;\n");

    const diff = lab.diffToSource(root, project.id, source);
    expect(diff.ok).toBe(true);
    const byPath = Object.fromEntries(
      diff.changes.map((c: { path: string; status: string }) => [c.path, c.status]),
    );
    expect(byPath["src/a.ts"]).toBe("modified");
    expect(byPath["src/b.ts"]).toBe("added");
    // Production source is untouched by a preview.
    expect(fs.readFileSync(path.join(source, "src", "a.ts"), "utf8")).toContain("a = 1");
  });

  it("applies only approved files and rolls back exactly", () => {
    const { project } = lab.createProject(root, { name: "apply", template: "blank" });
    lab.writeFile(root, project.id, "src/a.ts", "export const a = 2;\n");
    lab.writeFile(root, project.id, "src/b.ts", "export const b = 3;\n");

    const applied = lab.applyToSource(root, project.id, source, ["src/a.ts"]);
    expect(applied.ok).toBe(true);
    expect(fs.readFileSync(path.join(source, "src", "a.ts"), "utf8")).toContain("a = 2");
    // Unapproved file was never written.
    expect(fs.existsSync(path.join(source, "src", "b.ts"))).toBe(false);

    const rolled = lab.rollbackApply(root, applied);
    expect(rolled.ok).toBe(true);
    expect(fs.readFileSync(path.join(source, "src", "a.ts"), "utf8")).toContain("a = 1");
  });

  it("refuses a stale preview instead of creating a conflicting change", () => {
    const { project } = lab.createProject(root, { name: "stale", template: "blank" });
    lab.writeFile(root, project.id, "src/a.ts", "export const a = 9;\n");
    const diff = lab.diffToSource(root, project.id, source);
    expect(diff.ok).toBe(true);
    // Someone edits production between preview and apply.
    fs.writeFileSync(path.join(source, "src", "a.ts"), "export const a = 5;\n", "utf8");
    const reviewed = Object.fromEntries(
      diff.changes.map((c: { path: string; sourceHash: string | null }) => [c.path, c.sourceHash]),
    );
    const applied = lab.applyToSource(root, project.id, source, ["src/a.ts"], { expect: reviewed });
    expect(applied.ok).toBe(false);
    expect(applied.stale).toContain("src/a.ts");
    expect(fs.readFileSync(path.join(source, "src", "a.ts"), "utf8")).toContain("a = 5");
  });

  it("removes rollback backups only with the project, and records history", () => {
    const { project } = lab.createProject(root, { name: "history", template: "blank" });
    lab.writeFile(root, project.id, "src/a.ts", "export const a = 7;\n");
    lab.applyToSource(root, project.id, source, ["src/a.ts"]);
    const history = lab.historyOf(root).map((h: { kind: string }) => h.kind);
    expect(history).toContain("apply");
    expect(history).toContain("create");
    expect(lab.listApplies(root)).toHaveLength(1);
  });
});

describe("sandbox lab runtime + commands", () => {
  it("verifies runtimes by executing them, not just finding them", async () => {
    const runtime = await lab.detectRuntime();
    const node = runtime.tools.find((t: { id: string }) => t.id === "node");
    expect(node.ok).toBe(true);
    expect(node.version).toMatch(/^\d+\./);
  });

  it("runs a real command inside the project folder", async () => {
    const { project } = lab.createProject(root, { name: "run", template: "node" });
    const result = await lab.runCommand(root, {
      id: project.id,
      command: "node -e \"console.log('sandbox-ok')\"",
    });
    expect(result.ok).toBe(true);
    expect(result.output).toContain("sandbox-ok");
    expect(result.engine).toBeTruthy();
    const log = lab.readLog(root, project.id);
    expect(log).toContain("sandbox-ok");
    if (result.isolated) expect(log).not.toMatch(/not OS-isolated/);
    else expect(log).toMatch(/not OS-isolated/);
  });

  it("gives a host-run command the scrubbed environment: the markers and PATH, never a secret", async () => {
    process.env["FRIDAY_TEST_API_KEY"] = "sk-must-not-leak";
    try {
      const { project } = lab.createProject(root, { name: "scrubbed", template: "node" });
      const result = await lab.runCommand(root, {
        id: project.id,
        command:
          "node -e \"console.log('key=' + (process.env.FRIDAY_TEST_API_KEY || 'none') + ' sandbox=' + process.env.FRIDAY_SANDBOX)\"",
      });
      expect(result.ok).toBe(true);
      expect(result.output).toContain("key=none sandbox=1");
      expect(result.output).not.toContain("sk-must-not-leak");
    } finally {
      delete process.env["FRIDAY_TEST_API_KEY"];
    }
  });

  it("keeps the proxy and certificate names only for a networked run, and drops every secret", () => {
    const source = {
      PATH: "/bin",
      HTTPS_PROXY: "http://proxy.local:8080",
      NODE_EXTRA_CA_CERTS: "/certs/corp.pem",
      OPENAI_API_KEY: "sk-must-not-leak",
      GITHUB_TOKEN: "ghp-must-not-leak",
      NODE_OPTIONS: "--require ./evil.js",
    };
    const offline = lab.hostSpawnEnv(source, false) as Record<string, string>;
    expect(offline["PATH"]).toBe("/bin");
    expect(offline["HTTPS_PROXY"]).toBeUndefined();
    expect(offline["NODE_EXTRA_CA_CERTS"]).toBeUndefined();
    const online = lab.hostSpawnEnv(source, true) as Record<string, string>;
    expect(online["HTTPS_PROXY"]).toBe("http://proxy.local:8080");
    expect(online["NODE_EXTRA_CA_CERTS"]).toBe("/certs/corp.pem");
    for (const env of [offline, online]) {
      expect(env["OPENAI_API_KEY"]).toBeUndefined();
      expect(env["GITHUB_TOKEN"]).toBeUndefined();
      expect(env["NODE_OPTIONS"]).toBe("");
    }
  });

  it("hands the sandbox markers, and never a secret, into a container or WSL wrap", async () => {
    const engines = require("../../electron/sandbox-engines.cjs") as Record<string, unknown>;
    const real = { ...engines };
    const realWrap = real["wrap"] as (id: string, o: Record<string, unknown>) => { line: string };
    process.env["FRIDAY_TEST_API_KEY"] = "sk-must-not-leak";
    const seen: { id: string; options: Record<string, unknown> }[] = [];
    Object.assign(engines, {
      probeEngine: async () => ({ ready: true }),
      engineForCommand: (id: string) => id,
      // Refuse the wrap so nothing starts a container on this machine.
      wrap: (id: string, options: Record<string, unknown>) => {
        seen.push({ id, options });
        return { ok: false, error: "test: no container here" };
      },
    });
    try {
      const { project } = lab.createProject(root, { name: "markers", template: "node" });
      fs.mkdirSync(path.join(root, "sandbox", "projects", project.id, "src"), { recursive: true });
      for (const engine of ["docker", "wsl"]) {
        const result = await lab.runCommand(root, {
          id: project.id,
          command: "node main.mjs",
          engine,
          cwd: "src",
        });
        expect(result.ok).toBe(false);
      }
      expect(seen.map((s) => s.id)).toEqual(["docker", "wsl"]);
      for (const { id, options } of seen) {
        const env = options["env"] as Record<string, string>;
        expect(env["FRIDAY_SANDBOX"]).toBe("1");
        expect(env["FRIDAY_SANDBOX_PROJECT"]).toBe(project.id);
        expect(env["FRIDAY_SANDBOX_ENGINE"]).toBe(id);
        expect(env["FRIDAY_SANDBOX_ISOLATED"]).toBe("1");
        // The marker names the folder the guest works in, so it maps to the guest path.
        expect(env["FRIDAY_SANDBOX_DIR"]).toBe(options["dir"]);
        expect(Object.keys(env).sort()).toEqual(
          [
            "CI",
            "FORCE_COLOR",
            "FRIDAY_SANDBOX",
            "FRIDAY_SANDBOX_DIR",
            "FRIDAY_SANDBOX_ENGINE",
            "FRIDAY_SANDBOX_ISOLATED",
            "FRIDAY_SANDBOX_PROJECT",
          ].sort(),
        );
        expect(Object.values(env)).not.toContain("sk-must-not-leak");
      }
      // Through the real wrap the markers land on the container line, the folder as /work.
      const line = realWrap("docker", seen[0]!.options).line;
      expect(line).toContain(" -e FRIDAY_SANDBOX=1 ");
      expect(line).toContain(` -e FRIDAY_SANDBOX_PROJECT=${project.id} `);
      expect(line).toContain(" -e FRIDAY_SANDBOX_DIR=/work ");
      expect(line).not.toContain("sk-must-not-leak");
      expect(line).not.toContain("FRIDAY_TEST_API_KEY");
      const wsl = realWrap("wsl", seen[1]!.options).line;
      expect(wsl).toContain("export FRIDAY_SANDBOX=");
      expect(wsl).toContain("export FRIDAY_SANDBOX_ENGINE=");
      expect(wsl).not.toContain("sk-must-not-leak");
    } finally {
      Object.assign(engines, real);
      delete process.env["FRIDAY_TEST_API_KEY"];
    }
  });

  it("refuses a working directory outside the project", async () => {
    const { project } = lab.createProject(root, { name: "escape", template: "node" });
    const result = await lab.runCommand(root, {
      id: project.id,
      command: "node -v",
      cwd: "../../..",
    });
    expect(result.ok).toBe(false);
  });

  it("plans check commands from the project files without spawning", () => {
    const node = lab.createProject(root, { name: "checks-node", template: "node" });
    const nodePlan = lab.planProjectChecks(root, node.project.id);
    expect(nodePlan.ok).toBe(true);
    expect(nodePlan.checks.map((c: { id: string }) => c.id)).toContain("test");

    const py = lab.createProject(root, { name: "checks-py", template: "pytest" });
    const pyPlan = lab.planProjectChecks(root, py.project.id);
    expect(pyPlan.checks.map((c: { id: string }) => c.id)).toEqual(
      expect.arrayContaining(["compileall", "pytest", "ruff"]),
    );

    const go = lab.createProject(root, { name: "checks-go", template: "go" });
    expect(
      lab.planProjectChecks(root, go.project.id).checks.map((c: { id: string }) => c.id),
    ).toEqual(expect.arrayContaining(["govet", "gotest"]));

    const rust = lab.createProject(root, { name: "checks-rust", template: "rust" });
    expect(
      lab.planProjectChecks(root, rust.project.id).checks.map((c: { id: string }) => c.id),
    ).toEqual(expect.arrayContaining(["cargocheck", "cargotest"]));

    const java = lab.createProject(root, { name: "checks-java", template: "java" });
    expect(
      lab.planProjectChecks(root, java.project.id).checks.map((c: { id: string }) => c.id),
    ).toContain("javac");
  });

  it("ships linux/go/rust/pytest templates inside the project folder", () => {
    expect(Object.keys(lab.TEMPLATES)).toEqual(
      expect.arrayContaining([
        "blank",
        "node",
        "python",
        "pytest",
        "go",
        "rust",
        "linux",
        "java",
        "cmake",
        "container",
        "deno",
        "friday",
      ]),
    );
    const linux = lab.createProject(root, { name: "linux-tpl", template: "linux" });
    expect(linux.ok).toBe(true);
    expect(lab.readFile(root, linux.project.id, "Makefile").ok).toBe(true);
  });
});
