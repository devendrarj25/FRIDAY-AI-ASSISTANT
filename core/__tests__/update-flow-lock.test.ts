/**
 * The update flow (npm run update:root, npm run update:app) has its own content lock: config/update-flow-lock.json,
 * an explicit file list in scripts/workflow-lock.cjs and one virtual key per package.json command. Its `enforced`
 * flag is its own: false checks nothing, true fails on any later difference and names the one command that re-locks.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const root = path.resolve(__dirname, "..", "..");
const read = (file: string) => fs.readFileSync(path.join(root, file), "utf8");
const RELOCK = "node scripts/workflow-lock.cjs --update-flow --write";

type Kind = "workflows" | "cmd-chain" | "update-flow";
const lock = require_("../../scripts/workflow-lock.cjs") as {
  UPDATE_FLOW_FILES: string[];
  PACKAGE_SCRIPT_KEYS: string[];
  updateFlowFiles: () => string[];
  currentUpdateFlow: (base?: string) => Record<string, string>;
  readUpdateFlowLock: (base?: string) => Record<string, string>;
  writeUpdateFlowLock: (base?: string) => void;
  isEnforced: (kind: Kind, base?: string) => boolean;
  verify: (kind: Kind, base?: string) => { enforced: boolean; problems: string[] };
  chainFiles: (base?: string) => string[];
};
const script = path.join(root, "scripts", "workflow-lock.cjs");
const lockRel = path.join("config", "update-flow-lock.json");

describe("the live update flow lock", () => {
  it("every listed file exists and the ten package.json commands are present", () => {
    for (const file of lock.UPDATE_FLOW_FILES) {
      expect(fs.existsSync(path.join(root, file)), file).toBe(true);
    }
    const scripts = (JSON.parse(read("package.json")) as { scripts: Record<string, string> })
      .scripts;
    expect(lock.PACKAGE_SCRIPT_KEYS).toHaveLength(10);
    for (const name of lock.PACKAGE_SCRIPT_KEYS) expect(scripts[name], name).toBeTruthy();
    expect(lock.UPDATE_FLOW_FILES).toContain("scripts/update-root.cjs");
    expect(lock.UPDATE_FLOW_FILES).toContain("scripts/update-app.cjs");
  });

  it("holds while its own switch is on and checks nothing while it is off", () => {
    const body = JSON.parse(read(lockRel)) as { enforced?: unknown };
    expect(lock.isEnforced("update-flow")).toBe(body.enforced === true);
    expect(
      lock.verify("update-flow").problems,
      `re-lock after a deliberate change: ${RELOCK}`,
    ).toEqual([]);
    const run = spawnSync(process.execPath, [script, "--update-flow"], { encoding: "utf8" });
    expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  });

  it("the CMD chain list stays the 15 files of the build guide and holds no update file", () => {
    const chain = lock.chainFiles();
    expect(chain).toHaveLength(15);
    expect(chain.filter((file) => /update-(root|app|console)/.test(file))).toEqual([]);
  });
});

describe("on a temporary copy", () => {
  let tmp = "";
  const fixture = () => {
    for (const file of lock.UPDATE_FLOW_FILES) {
      fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true });
      fs.writeFileSync(path.join(tmp, file), `// ${file}\n`);
    }
    const scripts: Record<string, string> = {};
    for (const name of lock.PACKAGE_SCRIPT_KEYS) scripts[name] = `node ${name}`;
    writePackage({ scripts, dependencies: { a: "1.0.0" } });
    fs.mkdirSync(path.join(tmp, "config"), { recursive: true });
  };
  const writePackage = (body: unknown) =>
    fs.writeFileSync(path.join(tmp, "package.json"), `${JSON.stringify(body, null, 2)}\n`);
  const setEnforced = (value: unknown) => {
    const file = path.join(tmp, lockRel);
    const body = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    body["enforced"] = value;
    fs.writeFileSync(file, `${JSON.stringify(body, null, 2)}\n`);
  };
  const cli = (...args: string[]) =>
    spawnSync(process.execPath, [script, "--update-flow", "--root", tmp, ...args], {
      encoding: "utf8",
    });

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-update-flow-"));
    fixture();
  });
  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("enforced true: unchanged holds, an appended line fails, the CLI names the re-lock command", () => {
    lock.writeUpdateFlowLock(tmp);
    setEnforced(true);
    expect(lock.verify("update-flow", tmp)).toEqual({ enforced: true, problems: [] });
    expect(cli().status).toBe(0);
    fs.appendFileSync(path.join(tmp, "scripts", "update-root.cjs"), "// edit\n");
    expect(lock.verify("update-flow", tmp).problems).toEqual([
      "scripts/update-root.cjs: changed since it was locked",
    ]);
    const run = cli();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("changed since it was locked");
    expect(run.stderr).toContain(RELOCK);
    expect(cli("--write").status).toBe(0);
    expect(lock.isEnforced("update-flow", tmp)).toBe(true);
    expect(cli().status).toBe(0);
  });

  it("enforced false: a changed file passes, the CLI says the lock is off, --write keeps the flag", () => {
    lock.writeUpdateFlowLock(tmp);
    fs.appendFileSync(path.join(tmp, "scripts", "update-app.cjs"), "// edit\n");
    expect(lock.verify("update-flow", tmp)).toEqual({ enforced: false, problems: [] });
    const run = cli();
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("lock is off");
    expect(cli("--write").status).toBe(0);
    expect(lock.isEnforced("update-flow", tmp)).toBe(false);
  });

  it("a CRLF rewrite still holds", () => {
    lock.writeUpdateFlowLock(tmp);
    setEnforced(true);
    const file = path.join(tmp, "scripts", "update-root.cmd");
    fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\n/g, "\r\n"));
    expect(lock.verify("update-flow", tmp).problems).toEqual([]);
  });

  it("a changed command fails, an unrelated dependency edit does not, a removed command is named", () => {
    lock.writeUpdateFlowLock(tmp);
    setEnforced(true);
    const base = JSON.parse(fs.readFileSync(path.join(tmp, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
    };
    writePackage({ ...base, dependencies: { a: "2.0.0", b: "1.0.0" } });
    expect(lock.verify("update-flow", tmp).problems).toEqual([]);
    writePackage({ ...base, scripts: { ...base.scripts, "update:root": "node other.cjs" } });
    expect(lock.verify("update-flow", tmp).problems).toEqual([
      "package.json#scripts.update:root: changed since it was locked",
    ]);
    const { "update:app": _gone, ...rest } = base.scripts;
    void _gone;
    writePackage({ ...base, scripts: rest });
    expect(lock.verify("update-flow", tmp).problems).toEqual([
      "package.json#scripts.update:app: changed since it was locked",
    ]);
  });

  it("writing throws and writes nothing when a listed file is missing", () => {
    fs.rmSync(path.join(tmp, "scripts", "update-git.cjs"));
    expect(() => lock.writeUpdateFlowLock(tmp)).toThrow(/scripts\/update-git\.cjs/);
    expect(fs.existsSync(path.join(tmp, lockRel))).toBe(false);
  });

  it("kind isolation: a chain-file edit does not trip the update flow lock", () => {
    lock.writeUpdateFlowLock(tmp);
    setEnforced(true);
    fs.mkdirSync(path.join(tmp, "scripts"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "scripts", "doctor.cjs"), "// edited\n");
    expect(lock.verify("update-flow", tmp).problems).toEqual([]);
  });
});
