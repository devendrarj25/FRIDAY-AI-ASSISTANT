/**
 * An isolated run on a PC with Docker or Podman (electron/sandbox.cjs, sandbox-engines.cjs, plugin-harness.cjs): the
 * image has the Node line FRIDAY takes, the limits of the guarded process hold in the container too, and an engine that
 * cannot run the code gives way to the guarded process and says so. A small stand-in for `docker` runs the very command
 * line that the real one would get; the last test uses the real one where there is one.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const load = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const ENGINES = load.resolve("../../electron/sandbox-engines.cjs");
const SANDBOX = load.resolve("../../electron/sandbox.cjs");
const harness = load("../../electron/plugin-harness.cjs") as {
  onceScript: (options: Record<string, unknown>) => string;
};

type Run = {
  ok: boolean;
  output: string;
  engine: string;
  isolated: boolean;
  warning: string | null;
  result: { ok: boolean; error: string; answers: { ok: boolean; result?: unknown }[] } | null;
};
type Engines = {
  wrap: (id: string, options: object) => { ok: boolean; line: string };
  nodeContainerImage: (policy?: { nodeLine: string }) => string;
  ensureImage: (
    engine: string,
    image: string,
    deps: object,
  ) => Promise<{ ok: boolean; error: string }>;
  ENGINES: { id: string; image?: string }[];
  ensureSelected: () => Promise<object>;
};

const realPlatform = process.platform;
const realPath = process.env["PATH"];
const temps: string[] = [];
const temp = () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-container-")));
  temps.push(dir);
  return dir;
};
const forget = () => {
  delete load.cache[ENGINES];
  delete load.cache[SANDBOX];
};
afterEach(() => {
  vi.restoreAllMocks();
  process.env["PATH"] = realPath;
  Object.defineProperty(process, "platform", { value: realPlatform });
  forget();
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** Both modules made anew, as on `platform`, with `engine` as the one that is ready. */
function fresh(engine = "docker", platform: string = realPlatform) {
  forget();
  Object.defineProperty(process, "platform", { value: platform });
  const engines = load(ENGINES) as Engines;
  const sandbox = load(SANDBOX) as {
    runIsolated: (options: object) => Promise<Run>;
    containerImage: (engine: string, python: boolean) => string;
  };
  Object.defineProperty(process, "platform", { value: realPlatform });
  engines.ensureSelected = async () => ({ id: engine, label: engine, isolated: true });
  return { engines, sandbox };
}

/** A `docker` that is first on PATH: `run` starts the given command in the mounted run folder. */
function standIn({ image = true, pull = 0, run = "" } = {}) {
  const bin = temp();
  const log = path.join(bin, "log");
  fs.writeFileSync(
    path.join(bin, "docker"),
    `#!/bin/sh
printf '%s\\n' "$*" >> '${log}'
case "$1" in
  image) ${image ? "date -u +%Y-%m-%dT%H:%M:%SZ" : "exit 1"} ;;
  pull) echo "dial tcp: no such host" >&2; exit ${pull} ;;
  run)
    ${run}
    while [ $# -gt 0 ]; do
      case "$1" in -v) case "$2" in *:/work) cd "\${2%:/work}" ;; esac ;; -lc) exec sh -c "$2" ;; esac
      shift
    done ;;
esac
`,
    { mode: 0o755 },
  );
  fs.symlinkSync(process.execPath, path.join(bin, "node"));
  process.env["PATH"] = `${bin}${path.delimiter}${realPath}`;
  return () => fs.readFileSync(log, "utf8");
}

const LIMITS = ["--permission", "--allow-fs-read=*", "--allow-fs-write=."];
const writeOut = (target: string) => `import { writeFileSync } from "node:fs";
let error = "";
try { writeFileSync(${JSON.stringify(target)}, "x"); } catch (failure) { error = failure.code; }
writeFileSync("result.json", JSON.stringify({ ok: true, error }));
`;

/** The script of a throwaway plugin run, and what it was told to do. */
function pluginRun(dir: string, code: string) {
  fs.writeFileSync(path.join(dir, "index.cjs"), code);
  return harness.onceScript({
    plugin: {
      id: "plugins/custom/probe",
      dir,
      entry: "index.cjs",
      manifest: {},
      api: 2,
      dataDir: path.join(dir, "data"),
      permissions: [],
      timeoutMs: 5000,
    },
    tasks: [{ op: "self-test" }],
  });
}

describe("the image of a container run", () => {
  it("is the Node line FRIDAY takes, for every engine, and no version is typed", () => {
    const { engines, sandbox } = fresh();
    const { nodeLine } = JSON.parse(
      fs.readFileSync(path.join(root, "config/toolchain-versions.json"), "utf8"),
    );
    expect(engines.nodeContainerImage({ nodeLine: "28" })).toBe("node:28-alpine");
    expect(engines.ENGINES.find((one) => one.id === "docker")?.image).toBe(
      `node:${nodeLine}-alpine`,
    );
    expect(sandbox.containerImage("podman", false)).toBe(
      `docker.io/library/node:${nodeLine}-alpine`,
    );
    expect(sandbox.containerImage("podman", true)).toMatch(/^docker\.io\/library\/python:3\./);
    for (const file of ["sandbox-engines", "sandbox-lab", "sandbox"])
      expect(fs.readFileSync(path.join(root, `electron/${file}.cjs`), "utf8")).not.toMatch(
        /node:\d/,
      );
  });

  it("is fetched once when it is missing, renewed when it is old, and a failed fetch says why", async () => {
    const { engines } = fresh();
    const calls: string[] = [];
    const answer = (created: string, pulled = true) => ({
      run: async (_bin: string, args: string[]) => {
        calls.push(args[0]!);
        return args[0] === "pull"
          ? { ok: pulled, output: "Pulling\ndial tcp: no such host\n" }
          : { ok: Boolean(created), output: created };
      },
    });
    await Promise.all([
      engines.ensureImage("docker", "a", answer("")),
      engines.ensureImage("docker", "a", answer("")),
    ]);
    expect(calls.splice(0)).toEqual(["image", "pull"]);
    await engines.ensureImage("docker", "new", answer(new Date().toISOString()));
    expect(calls.splice(0)).toEqual(["image"]);
    await engines.ensureImage("docker", "old", answer("2020-01-01T00:00:00Z"));
    expect(calls.splice(0)).toEqual(["image", "pull"]);
    const none = await engines.ensureImage("docker", "b", answer("", false));
    expect(none).toEqual({
      ok: false,
      error: "The container image b could not be fetched (dial tcp: no such host).",
    });
  });
});

describe.skipIf(process.platform === "win32")("a run with a container engine", () => {
  it("holds the code to the same limits as the guarded process", async () => {
    const log = standIn();
    const { sandbox } = fresh();
    const outside = path.join(temp(), "written.txt");
    const run = await sandbox.runIsolated({
      root: temp(),
      code: writeOut(outside),
      nodeArgs: LIMITS,
    });
    expect([run.ok, run.engine, run.isolated], run.output).toEqual([true, "docker", true]);
    expect(run.result?.error).toBe("ERR_ACCESS_DENIED");
    expect(fs.existsSync(outside)).toBe(false);
    expect(log()).toMatch(/ node:\d+-alpine sh -lc node '--permission' /);
  });

  it("runs in the guarded process, and says so, when the image cannot be fetched", async () => {
    const log = standIn({ image: false, pull: 1 });
    const { sandbox } = fresh();
    const run = await sandbox.runIsolated({ root: temp(), code: "console.log('here')\n" });
    expect([run.ok, run.engine, run.isolated]).toEqual([true, "process", false]);
    expect(run.output).toContain("here");
    expect(run.warning).toMatch(/could not be fetched .*no such host.*Ran in the guarded process/);
    expect(log()).not.toMatch(/^run/m);
  });

  it("runs in the guarded process when the engine cannot start the container, not when the code fails", async () => {
    standIn({ run: 'echo "docker: Error response from daemon: no space left" >&2; exit 125' });
    const { sandbox } = fresh();
    const run = await sandbox.runIsolated({ root: temp(), code: "console.log('here')\n" });
    expect([run.ok, run.engine]).toEqual([true, "process"]);
    expect(run.warning).toMatch(/could not start its container/);
    standIn();
    const own = await fresh().sandbox.runIsolated({ root: temp(), code: "process.exit(3)\n" });
    expect([own.ok, own.engine]).toEqual([false, "docker"]);
  });

  it("does not start what Stop everything ended while the image was fetched", async () => {
    const log = standIn();
    const { engines, sandbox } = fresh();
    const stop = (load(SANDBOX) as { stopContainers: () => void }).stopContainers;
    engines.ensureImage = async () => {
      stop();
      return { ok: false, error: "killed" };
    };
    const run = await sandbox.runIsolated({ root: temp(), code: "console.log('here')\n" });
    expect(run.ok).toBe(false);
    expect(run.output).toMatch(/Stop everything/);
    // The stand-in was never asked to run anything.
    expect(log).toThrow(/ENOENT/);
  });
});

describe("on Windows", () => {
  /** What the started program gets: cmd.exe reads its signs first, then the program splits the line. */
  function received(line: string) {
    let plain = "";
    let quoted = false;
    for (let at = 0; at < line.length; at += 1) {
      const sign = line[at]!;
      if (sign === "^" && !quoted) plain += line[(at += 1)] ?? "";
      else {
        if (sign === '"') quoted = !quoted;
        else if (!quoted && /[&|<>]/.test(sign))
          throw new Error(`cmd.exe splits the line at ${at}`);
        plain += sign;
      }
    }
    return [...plain.matchAll(/(?:[^\s"]|"(?:\\.|[^"\\]|\\(?!"))*")+/g)].map(([word]) =>
      word.replace(/^"|"$/g, "").replace(/\\"/g, '"'),
    );
  }

  // Windows has no user number; a runner that plays Windows may be root or not.
  it.each([0, 1001])("hands an engine its command whole, whatever is in it (user %s)", (user) => {
    if (process.getuid) vi.spyOn(process, "getuid").mockReturnValue(user);
    const { engines } = fresh("docker", "win32");
    const command = `node -e "a && b" 'x | y' > out.txt`;
    const words = received(
      engines.wrap("docker", { command, dir: "/run folder", env: { MARK: "a b" } }).line,
    );
    expect(words.slice(0, 3)).toEqual(["docker", "run", "--rm"]);
    expect(words[words.indexOf("-e") + 1]).toBe("MARK=a b");
    expect(words[words.indexOf("-v") + 1]).toMatch(/run folder:\/work$/);
    expect(words.slice(-3)).toEqual(["sh", "-lc", command]);
    const wsl = received(engines.wrap("wsl", { command, dir: "/run", env: {} }).line);
    expect(wsl.slice(0, 4)).toEqual(["wsl.exe", "-e", "bash", "-lc"]);
    expect(wsl[4]).toMatch(/^cd '.*' && node -e "a && b" 'x \| y' > out\.txt$/);
    expect(wsl).toHaveLength(5);
  });

  it.each([
    ["docker", /has no place for the folders of this PC/],
    ["wsl", /does not hand back what the run wrote/],
    ["sandboxie", /does not hand back what the run wrote/],
  ])("tests a plugin in the guarded process when %s cannot reach it", async (engine, why) => {
    const { sandbox } = fresh(engine, "win32");
    const dir = temp();
    const run = await sandbox.runIsolated({
      root: temp(),
      extraBinds: [dir],
      code: pluginRun(dir, "module.exports = { selfTest: () => 7 };\n"),
    });
    expect(run.result?.answers[0]).toMatchObject({ ok: true, result: 7 });
    expect([run.engine, run.isolated]).toEqual(["process", false]);
    expect(run.warning).toMatch(why);
  });
});

describe("the process of a plugin", () => {
  it("does not run a plugin on a Node that cannot hold it, and says what is needed", () => {
    const dir = temp();
    const script = path.join(dir, "main.mjs");
    fs.writeFileSync(script, pluginRun(dir, "console.log('it ran');\n"));
    const old = path.join(dir, "old.cjs");
    fs.writeFileSync(
      old,
      'const m = require("node:module"); m.registerHooks = undefined; m.syncBuiltinESMExports();\n',
    );
    const run = spawnSync(process.execPath, ["--require", old, script], {
      cwd: dir,
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(
      /^Node\.js \S+ is too old .* FRIDAY needs Node\.js 22\.15 or newer/m,
    );
    expect(run.stdout).not.toContain("it ran");
  });

  const daemon = spawnSync("docker", ["info", "--format", "{{.OSType}}"], { encoding: "utf8" });
  it.skipIf(process.platform === "win32" || daemon.stdout?.trim() !== "linux")(
    "works in a real container, with its files closed there",
    async () => {
      const { sandbox } = fresh();
      const dir = temp();
      const run = await sandbox.runIsolated({
        root: temp(),
        extraBinds: [dir],
        nodeArgs: LIMITS,
        timeoutMs: 60_000,
        code: pluginRun(
          dir,
          `module.exports = { selfTest() {
  try { require("node:fs"); return "open"; } catch (error) { return error.message; }
} };\n`,
        ),
      });
      expect(run.result?.answers[0]?.result, run.output).toMatch(
        /A plugin does not open files itself/,
      );
      // Only a registry that does not answer sends the run back to the guarded process.
      if (!run.isolated) expect(run.warning).toMatch(/could not be fetched|could not start/);
    },
    700_000,
  );
});
