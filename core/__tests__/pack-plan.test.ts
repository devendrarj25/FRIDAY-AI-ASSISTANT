/**
 * What goes into the EXE and where it is unpacked (scripts/pack-plan.cjs): the owner's build folder is his FRIDAY folder
 * too, so nothing of his may be packed, whatever it is called and wherever it lies, and nothing of hers may be forgotten.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, "../..");

type Row = { path: string; kind: string; pack?: boolean };
type Resource = { from: string; to?: string; filter?: string[] };
type Config = { files: string[]; extraResources: Resource[] };
type Plan = {
  how: string;
  left: string[];
  old: string[];
  edited: string[];
  sets: { from: string; to: string; files: string[] }[];
};
const pack = require_("../../scripts/pack-plan.cjs") as {
  readConfig: (root?: string) => Config;
  planOf: (input: { root: string; config?: Config }) => Plan;
  configOf: (plan: Plan) => Config;
  filesOf: (plan: Plan) => Record<string, string>;
  sourceOf: (name: string) => string;
  strangers: (names: string[]) => string[];
  packTable: () => { to: string; from: string; about: string }[];
  tableMarkdown: () => string;
};
const contract = require_("../../electron/friday-contract.cjs") as {
  PATHS: Row[];
  classOf: (rel: string) => { kind: string };
  isHers: (rel: string) => boolean;
};
const manifest = require_("../../scripts/builtins-manifest.cjs") as {
  write: (
    root: string,
    out: string,
    options: { release: string; plan: Plan },
  ) => { trees: Record<string, { id: string }[]>; files: Record<string, string> };
  verify: (root: string, file: string) => { ok: boolean; problems: string[] };
};
const { trackedFiles } = require_("../../scripts/arrange-project.cjs") as {
  trackedFiles: () => string[] | null;
};
const { getFileMatchers, copyFiles } = require_("app-builder-lib/out/fileMatcher") as {
  getFileMatchers: (
    config: Config,
    name: string,
    to: string,
    options: Record<string, unknown>,
  ) => unknown[];
  copyFiles: (matchers: unknown[], transformer: null, hardLinks: boolean) => Promise<unknown>;
};

/** Copies as electron-builder does it: its own matchers over its own copy. */
async function packInto(
  root: string,
  config: Config,
  name: "extraResources" | "files",
  to: string,
) {
  const matchers = getFileMatchers(config, name, to, {
    macroExpander: (text: string) => text,
    customBuildOptions: {},
    globalOutDir: path.join(root, "release"),
    defaultSrc: root,
  });
  await copyFiles(matchers, null, false);
}
const namesIn = (dir: string) =>
  fs
    .readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).replace(/\\/g, "/"))
    .sort();

describe("a build in the owner's own folder", () => {
  // Letters, spaces and signs a pattern would read as its own.
  const HERS = [
    "electron/main.cjs",
    "kernel/main.py",
    "config/kernel.yaml",
    "config/voice/words.json",
    "skills/core/hers/skill.json",
    "skills/core/hers/skill.mjs",
    "plugins/core/hers/plugin.json",
    "tools/developer/hers/tool.json",
    "modules/system/hers/module.json",
    "agents/core/hers/agent.json",
    "agents/system/hers/agent.json",
    "workflows/core/hers/workflow.json",
    "resources/icons/friday.ico",
    "resources/samples/notes.txt",
    "installer/build/installer.nsh",
    "scripts/doctor.cjs",
    "scripts/release-engine.cjs",
    "public/character/friday/base.png",
    "testing/evals/brain-selftest/suite.json",
    "builder/cli.mjs",
    "updater/cli.mjs",
    "docs/FRIDAY_MCP.md",
    "CHANGELOG.md",
    "package.json",
  ];
  /** Files of his in folders that are packed. */
  const BETWEEN = [
    "electron/mera.cjs",
    "kernel/mine.py",
    "scripts/मेरा काम (2).cjs",
    "config/voice/mine.json",
    "skills/core/मेरा & skill [1]/skill.json",
    "skills/core/मेरा & skill [1]/deep/a.txt",
    "skills/core/hers/my {notes}, a.txt",
    "tools/developer/!mine/tool.json",
    "modules/system/mine/module.json",
    "agents/system/mine/agent.json",
    "plugins/core/mine$/plugin.json",
    "workflows/core/mine/workflow.json",
    "resources/samples/private.pdf",
    "installer/build/mine.ps1",
    "public/character/friday/me.png",
    "resources/wake/voice-of-mine.wav",
  ];
  const MARK = "MARKER OF THE OWNER";
  let root = "";
  let out = "";
  let plan: Plan;
  const put = (rel: string, body: string) => {
    const file = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };

  beforeAll(async () => {
    root = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "friday-pack-")),
      "मेरा FRIDAY & App (1)",
    );
    out = `${root} out`;
    // One file of his in every place of the table that is not hers, and beside each capability tree.
    for (const row of contract.PATHS) {
      if (
        row.pack ||
        contract.isHers(row.path) ||
        /^(?:App|TestApp|\.venv|node_modules|release|dist)/.test(row.path)
      )
        continue;
      const name = row.path.replace(/\*$/, "x");
      if (name.endsWith("/")) put(`${name}MARKER.json`, MARK);
      else if (!fs.existsSync(path.join(root, name))) put(name, MARK);
    }
    put("config/a name nobody listed.json", MARK);
    put("config/provider-keys.json", MARK);
    put("config/kernel.yaml.bak", MARK);
    put("resources/icons/mine.ico", MARK);
    for (const rel of BETWEEN) put(rel, MARK);
    for (const rel of HERS) put(rel, rel.endsWith(".json") ? JSON.stringify({ name: rel }) : rel);
    // What the build and the tools leave there.
    put("resources/build-info.json", "{}");
    put("resources/toolchain/7zip/pack.bin", "pack");
    put("resources/wake/friday-wake.json", "{}");
    put("kernel/__pycache__/main.cpython-314.pyc", "x");
    put("kernel/.ruff_cache/x", "x");
    put("resources/wake/.gitkeep", "");
    put("skills/core/hers/desktop.ini", MARK);
    put("dist-desktop/index.html", "<html>");
    const files = Object.fromEntries(
      HERS.map((rel) => [
        rel,
        crypto
          .createHash("sha256")
          .update(fs.readFileSync(path.join(root, rel)))
          .digest("hex"),
      ]),
    );
    put("system/update-archive.json", JSON.stringify({ commit: "x", files }));
    put("config/kernel.yaml", "changed by him");
    plan = pack.planOf({ root, config: pack.readConfig(ROOT) });
    manifest.write(root, path.join(root, "resources", "builtins.json"), {
      release: "1.2.3.4",
      plan,
    });
    const config = pack.configOf(plan);
    await packInto(root, config, "extraResources", path.join(out, "resources"));
    await packInto(root, config, "files", path.join(out, "asar"));
  });
  afterAll(() => fs.rmSync(path.dirname(root), { recursive: true, force: true }));

  it("packs no file of his, whatever it is called and wherever it lies", () => {
    const packed = [...namesIn(out)].filter(
      (name) => fs.readFileSync(path.join(out, name), "utf8") === MARK,
    );
    expect(packed).toEqual([]);
    expect(pack.strangers(namesIn(path.join(out, "resources")))).toEqual([]);
    expect(namesIn(out).filter((name) => /\.pyc$|ruff_cache/.test(name))).toEqual([]);
  });

  it("packs every file of hers that belongs into the program, and what the build made", () => {
    const beside = namesIn(path.join(out, "resources"));
    const want = [
      "kernel/main.py",
      "config/kernel.yaml",
      "config/voice/words.json",
      "skills/core/hers/skill.json",
      "skills/core/hers/skill.mjs",
      "plugins/core/hers/plugin.json",
      "tools/developer/hers/tool.json",
      "modules/system/hers/module.json",
      "agents/core/hers/agent.json",
      "agents/system/hers/agent.json",
      "workflows/core/hers/workflow.json",
      "icons/friday.ico",
      "samples/notes.txt",
      "installer/build/installer.nsh",
      "scripts/doctor.cjs",
      "scripts/release-engine.cjs",
      "character/friday/base.png",
      "testing/evals/brain-selftest/suite.json",
      "builder/cli.mjs",
      "updater/cli.mjs",
      "docs/FRIDAY_MCP.md",
      "CHANGELOG.md",
      "builtins.json",
      "build-info.json",
      "toolchain/7zip/pack.bin",
      "wake/friday-wake.json",
    ].sort();
    expect(beside).toEqual(want);
    expect(namesIn(path.join(out, "asar"))).toEqual([
      "dist-desktop/index.html",
      "electron/main.cjs",
      "package.json",
      "scripts/release-engine.cjs",
    ]);
  });

  it("names what it left out, a folder of his once, and the file of hers he changed", () => {
    expect(plan.how).toBe("update");
    expect(plan.edited).toEqual(["config/kernel.yaml"]);
    expect(plan.left).toEqual(
      [
        "agents/system/mine/",
        "config/voice/mine.json",
        "electron/mera.cjs",
        "installer/build/mine.ps1",
        "kernel/mine.py",
        "modules/system/mine/",
        "plugins/core/mine$/",
        "public/character/friday/me.png",
        "resources/samples/private.pdf",
        "resources/wake/voice-of-mine.wav",
        "scripts/मेरा काम (2).cjs",
        "skills/core/hers/my {notes}, a.txt",
        "skills/core/मेरा & skill [1]/",
        "tools/developer/!mine/",
        "workflows/core/mine/",
      ].sort(),
    );
  });

  it("builtins.json names the packed items and files, and proves them in the installed program", () => {
    const app = path.join(out, "resources");
    const file = path.join(app, "builtins.json");
    const written = JSON.parse(fs.readFileSync(file, "utf8"));
    const ids = Object.values(written.trees as Record<string, { id: string }[]>)
      .flat()
      .map((item) => item.id);
    expect(ids.sort()).toEqual([
      "agents/core/hers",
      "agents/system/hers",
      "modules/system/hers",
      "plugins/core/hers",
      "skills/core/hers",
      "tools/developer/hers",
      "workflows/core/hers",
    ]);
    // The packs have their own record; every other file has its size and hash, as its bytes are.
    expect(Object.keys(written.files)).toEqual(
      namesIn(app).filter((name) => !/^(?:builtins|build-info)\.json$|^toolchain\//.test(name)),
    );
    expect(written.files["config/kernel.yaml"]).toBe(
      `14 ${crypto.createHash("sha256").update("changed by him").digest("hex")}`,
    );
    expect(manifest.verify(app, file)).toEqual({ ok: true, problems: [] });
    fs.rmSync(path.join(app, "kernel", "main.py"));
    fs.writeFileSync(path.join(app, "config", "kernel.yaml"), "changed on him");
    fs.writeFileSync(path.join(app, "scripts", "stray.cjs"), "");
    expect(manifest.verify(app, file).problems).toEqual([
      "file differs: config/kernel.yaml",
      "missing file: kernel/main.py",
      "not in builtins.json: scripts/stray.cjs",
    ]);
  });
});

describe("the list of FRIDAY's files a build goes by", () => {
  const A = "a".repeat(40);
  const B = "b".repeat(40);
  let root = "";
  const put = (rel: string, body: string) => {
    const file = path.join(root, ...rel.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  };
  const plan = () => pack.planOf({ root, config: pack.readConfig(ROOT) });
  const laidDown = (commit: string, rels: string[]) =>
    put(
      "system/update-archive.json",
      JSON.stringify({ commit, files: Object.fromEntries(rels.map((rel) => [rel, "0"])) }),
    );
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-list-"));
    put("electron/main.cjs", "x");
    put("kernel/main.py", "x");
    put("kernel/new_in_this_version.py", "x");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it("a list of an older version never leaves new files of FRIDAY out of the EXE", () => {
    const old = ["electron/main.cjs", "kernel/main.py"];
    laidDown(A, old);
    put("system/update-record.json", JSON.stringify({ sourceCommit: A }));
    expect(plan().left).toEqual(["kernel/new_in_this_version.py"]);
    // Another commit was laid down since, and the list could not be written.
    put("system/update-record.json", JSON.stringify({ sourceCommit: B }));
    expect(plan()).toMatchObject({ how: "none", left: [], edited: [] });
    // A Git folder in which Git gives no answer: the list of an update before it says nothing about today.
    put("system/update-record.json", JSON.stringify({ sourceCommit: A }));
    put(".git", "gitdir: nowhere");
    expect(plan()).toMatchObject({ how: "none", left: [], edited: [] });
  });

  it("the package lock setup writes on this PC is no edit of his", () => {
    put("config/wheelhouse.lock.json", "{}");
    put("config/kernel.yaml", "mine");
    laidDown(A, [
      "electron/main.cjs",
      "kernel/main.py",
      "kernel/new_in_this_version.py",
      "config/wheelhouse.lock.json",
      "config/kernel.yaml",
    ]);
    expect(plan().edited.filter((name) => name.startsWith("config/"))).toEqual([
      "config/kernel.yaml",
    ]);
  });

  it("items of an older FRIDAY that lie on after an update are in no list of the EXE, and are not called his", () => {
    // modules/ui was a place of hers; the update from there leaves the items where they are.
    for (const at of ["modules/ui/svg-title-list", "tools/text/mera"])
      put(
        `${at}/${at.startsWith("modules") ? "module" : "tool"}.json`,
        JSON.stringify({ id: path.posix.basename(at), name: "x", version: "1.0.0" }),
      );
    put("tools/text/hers/tool.json", JSON.stringify({ id: "hers", name: "x", version: "1.0.0" }));
    laidDown(A, [
      "electron/main.cjs",
      "kernel/main.py",
      "kernel/new_in_this_version.py",
      "tools/text/hers/tool.json",
    ]);
    const today = plan();
    const written = manifest.write(root, path.join(root, "builtins.json"), {
      release: "1.2.3.4",
      plan: today,
    });
    expect(written.trees["modules"]).toEqual([]);
    expect((written.trees["tools"] || []).map((item) => item.id)).toEqual(["tools/text/hers"]);
    expect(today.left).toEqual(["tools/text/mera/"]);
    expect(today.old).toEqual([]);
    // A file with the bytes FRIDAY once shipped under that name is hers of old.
    put("tools/text/index.ts", "gone");
    const { printOf } = require_("../../scripts/retired-files.cjs") as {
      printOf: (data: Buffer) => string;
    };
    put(
      "scripts/retired-files.json",
      JSON.stringify({
        folders: { "tools/text/": { "index.ts": `~${printOf(Buffer.from("gone"))}` } },
      }),
    );
    expect(plan().old).toContain("tools/text/index.ts");
    expect(plan().old).not.toContain("tools/text/mera/");
  });
});

describe("the packed folders of this repository", () => {
  const config = pack.readConfig();

  it("forgets no tracked file of a packed folder without naming it here", () => {
    const tracked = trackedFiles();
    expect(tracked).toBeTruthy();
    const packed = new Set(
      pack
        .planOf({ root: ROOT })
        .sets.flatMap((set) => set.files.map((name) => (name ? `${set.from}/${name}` : set.from))),
    );
    // Folders whose whole content is for the source folder, or lies in app.asar.
    const NOT_BESIDE =
      /^(?:\.github|core|docs|electron|public|releases|src|testing|installer\/uninstall|kernel\/tests)\/|^[^/]+$/;
    const forgotten = (tracked || []).filter(
      (file) => file.includes("/") && !NOT_BESIDE.test(file) && !packed.has(file),
    );
    const scripts = config.extraResources.find((row) => row.from === "scripts")?.filter ?? [];
    const kernel = config.extraResources.find((row) => row.from === "kernel")?.filter ?? [];
    const said = [
      ...scripts.map((one) => `scripts/${one.slice(1)}`),
      ...kernel.map((one) => `kernel/${one.slice(1)}`),
    ];
    const unsaid = forgotten.filter(
      (file) =>
        !said.some((one) =>
          one.endsWith("/**")
            ? file.startsWith(one.slice(0, -2))
            : one.endsWith("*")
              ? file.startsWith(one.slice(0, -1))
              : one === file,
        ),
    );
    // The one-line exports of the trees are for the source folder (the program reads the folders themselves).
    expect(unsaid).toEqual([
      "agents/index.ts",
      "modules/index.ts",
      "plugins/index.ts",
      "resources/wake/.gitkeep",
      "skills/index.ts",
      "tools/index.ts",
      "workflows/index.ts",
    ]);
  });

  it("traces every packed place back to one source that is FRIDAY's", () => {
    expect(pack.sourceOf("kernel/main.py")).toBe("kernel/main.py");
    expect(pack.sourceOf("character/friday/base.png")).toBe("public/character/friday/base.png");
    expect(pack.sourceOf("samples/notes.txt")).toBe("resources/samples/notes.txt");
    expect(
      pack.strangers(["voices/me.wav", "skills/custom/mine/skill.json", "icons/mine.ico"]),
    ).toEqual(["voices/me.wav", "skills/custom/mine/skill.json", "icons/mine.ico"]);
  });

  it("has one table of what is unpacked where: every packed file has its line, every line says what it is", () => {
    const table = pack.packTable();
    expect(new Set(table.map((row) => row.to)).size).toBe(table.length);
    for (const row of table)
      expect(row.about, row.to).not.toMatch(/^a file or folder of yours$|^$/);
    const places = table.flatMap((row) => {
      const [first = "", ...more] = row.to.split(", ");
      return [first, ...more.map((name) => first.slice(0, first.lastIndexOf("/") + 1) + name)];
    });
    const plan = pack.planOf({ root: ROOT });
    for (const set of plan.sets)
      for (const name of set.files) {
        const to = `App/resources/${[set.to, name].filter(Boolean).join("/")}`;
        const line = places.some((place) =>
          place.endsWith("/")
            ? to.startsWith(place)
            : place.endsWith("/*")
              ? path.posix.dirname(to) === place.slice(0, -2)
              : place === to,
        );
        expect(line, to).toBe(true);
      }
    expect(pack.tableMarkdown()).toContain("| `App/resources/kernel/` | `kernel/` |");
  });
});
