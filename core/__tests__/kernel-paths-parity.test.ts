import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { hasCommand } from "./helpers/environment";

/**
 * The desktop and the service are two programs over one folder. Where one of them looks in another place, there are two
 * stores and nobody is told, so the kernel's own answers (kernel/paths.py) are asked and compared here.
 */
const root = resolve(__dirname, "../..");
const require_ = createRequire(import.meta.url);
const paths = require_(join(root, "electron/friday-paths.cjs"));
const contract = require_(join(root, "electron/friday-contract.cjs"));

const PYTHON = ["python3", "python"].find((name) => hasCommand(name)) ?? "";

function kernel<T>(code: string, input: unknown, env: Record<string, string> = {}): T {
  const script = `import json, sys\nsys.path.insert(0, "kernel")\nimport paths\n${code}`;
  const ran = spawnSync(PYTHON, ["-B", "-c", script], {
    cwd: root,
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, PYTHONUTF8: "1", ...env },
  });
  expect(ran.stderr).toBe("");
  return JSON.parse(ran.stdout) as T;
}

describe.skipIf(!PYTHON)("the kernel and the desktop name the same folders", () => {
  let home = "";
  const before = paths.profile();

  beforeAll(() => {
    home = join(mkdtempSync(join(tmpdir(), "friday-parity-")), "मेरा FRIDAY & App (1)");
    paths.setRoot(home);
  });
  afterAll(() => {
    paths.setProfile(before);
    paths.setRoot(null);
    rmSync(resolve(home, ".."), { recursive: true, force: true });
  });

  it.each(["production", "test"])("for every folder of the resolver, profile %s", (profile) => {
    paths.setProfile(profile);
    const names = contract.NAMES as string[];
    const env = { FRIDAY_ROOT: home, FRIDAY_PROFILE: profile, FRIDAY_DATA_DIR: "" };
    const theirs = kernel<string[]>(
      "print(json.dumps([str(paths.place(name)) for name in json.load(sys.stdin)]))",
      names,
      env,
    );
    expect(theirs).toEqual(names.map((name) => paths.dir(name)));
    const settings = "print(json.dumps([str(path) for path in paths.settings_databases()]))";
    expect(kernel<string[]>(settings, null, env)).toEqual([paths.databaseFile()]);
  });

  it("hands every Python program the folder and the profile it needs for that", () => {
    paths.setProfile("test");
    expect(paths.rootEnv()).toMatchObject({ FRIDAY_ROOT: home, FRIDAY_PROFILE: "test" });
  });

  it("answers whose a path is as the one table does", () => {
    const asked = (contract.PATHS as Array<{ path: string }>).flatMap(({ path }) => {
      const one = path.replace("*", "zz");
      const bare = one.replace(/\/$/, "");
      return [
        one,
        `${one}x/y.txt`,
        one.toUpperCase(),
        one.replaceAll("/", "\\"),
        `${bare}.bak`,
        `${bare}.corrupt-1`,
        `${bare}.4120.7.tmp`,
      ];
    });
    asked.push("mere kaagaz/patta.pdf", "./config//kernel.yaml.tmp", "config/mine.json.bak");
    const theirs = kernel<string[]>(
      "print(json.dumps([paths.class_of(rel) for rel in json.load(sys.stdin)]))",
      asked,
    );
    expect(asked.filter((rel, index) => contract.classOf(rel).kind !== theirs[index])).toEqual([]);
  });
});
