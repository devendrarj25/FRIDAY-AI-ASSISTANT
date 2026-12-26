/**
 * One life for every kind of capability (tools, skills, plugins, agents, modules, workflows), on a real temporary FRIDAY
 * root and through the real sandbox: a sample is installed off, checked by its own runtime, switched, changed by hand,
 * updated, put back, exported and imported again, copied, removed and brought back. And the attacks on each of them: an
 * entry that leaves the pack, a folder dropped into the workspace that says it is on, tested and safe, a file swapped after
 * the check, a helper file that stands in for the manifest.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeReleased } from "./helpers/released";

const require_ = createRequire(import.meta.url);
type Json = any;
const kinds = require_("../../electron/capability-kinds.cjs") as Json;
const lifecycle = require_("../../electron/tool-lifecycle.cjs") as Json;
const capabilities = require_("../../electron/capabilities.cjs") as Json;
const trust = require_("../../electron/capability-trust.cjs") as Json;
const runLog = require_("../../electron/capability-runs.cjs") as Json;
const verifier = require_("../../electron/capability-verify.cjs") as Json;
const importer = require_("../../electron/importer.cjs") as Json;
const desk = require_("../../electron/tool-desk.cjs") as Json;
const toolPack = require_("../../electron/tool-pack.cjs") as Json;
const engines = require_("../../electron/sandbox-engines.cjs") as Json;

const APP = path.resolve(__dirname, "../..");
const HAS_PYTHON = spawnSync("python", ["--version"]).status === 0;
const TREES = ["tools", "skills", "plugins", "agents", "modules", "workflows"];
/** The kinds whose sample runs code here (a workflow has none, a module needs Python). */
const CODE = TREES.filter((tree) => tree !== "workflows" && (tree !== "modules" || HAS_PYTHON));
const CHECKED = TREES.filter((tree) => tree !== "modules" || HAS_PYTHON);

let base = "";
let root = "";
let roots: Json = {};
beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), "friday-cap-life-"));
  root = path.join(base, "FRIDAY data");
  fs.mkdirSync(root);
  roots = { appRoot: APP, workspaceRoot: root };
  // The guarded process on every machine: a container engine on one of them must not decide what this proves.
  vi.spyOn(engines, "ensureSelected").mockResolvedValue({
    id: "process",
    isolated: false,
    detail: "guarded process",
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await removeReleased(base);
});

const folderOf = (id: string, at = root) => path.join(at, ...id.split("/"));
const itemOf = (id: string, at: Json = roots) => capabilities.getById(at, id);
const switchTo = (id: string, on: boolean) => capabilities.setEnabled(roots, id, on);

/** The sample of a kind as a folder, the way an owner has it on his disk. */
function sample(tree: string, into = base) {
  const written = lifecycle.writeTemplate(tree, into);
  expect(written.ok, written.error).toBe(true);
  return written.path as string;
}
function packIn(tree: string, dir: string): Json {
  const { collect, prepare } = kinds.readersOf(tree);
  const collected = collect(dir);
  const prepared = prepare(collected.packs, collected);
  expect(prepared.ok, prepared.error).toBe(true);
  expect(prepared.packs).toHaveLength(1);
  return prepared.packs[0];
}
const install = (tree: string, pack: Json, options: Json = {}, at: Json = roots) =>
  capabilities.installPack(at, pack, tree, options);
async function check(id: string, at: Json = roots): Promise<Json> {
  const tree = id.split("/")[0];
  const tested = await verifier.verifyCapability(
    { root: at.workspaceRoot, roots: at },
    { id, tree, dir: folderOf(id, at.workspaceRoot) },
    { allowInstall: false },
  );
  return { tested, marked: capabilities.markVerified(at, id, tested) };
}
/** Installs the sample of a kind and lets its check pass: the id. */
async function added(tree: string, change: Json = {}) {
  const done = install(tree, { ...packIn(tree, sample(tree)), ...change });
  expect(done.ok, done.error).toBe(true);
  const { tested, marked } = await check(done.id);
  expect(tested.ok, `${tree}: ${tested.error}`).toBe(true);
  expect(marked.ok, marked.error).toBe(true);
  return { id: done.id as string, tested, marked };
}
/** A file of the pack anybody could change by hand: its code, or a workflow's own manifest. */
const bodyOf = (id: string) => {
  const pack = lifecycle.loadPack(folderOf(id), id.split("/")[0], id);
  return path.join(folderOf(id), pack.entry || "workflow.json");
};
const breakCode = (tree: string) =>
  tree === "workflows"
    ? { steps: [{ id: "x", label: "Gone", kind: "tool", ref: "tools/none/none", action: "go" }] }
    : {
        code:
          tree === "modules" ? "raise RuntimeError('broken')\n" : "throw new Error('broken');\n",
      };

describe("the sample of every kind", () => {
  it.each(CHECKED)(
    "%s: installs off, passes its own check, and is on only by the rules",
    async (tree) => {
      const pack = packIn(tree, sample(tree));
      const done = install(tree, pack, { source: { type: "folder" } });
      expect(done).toMatchObject({ ok: true, enabled: false, needsVerification: true });
      expect(itemOf(done.id)).toMatchObject({
        enabled: false,
        origin: "workspace",
        editable: true,
      });
      expect(lifecycle.mayRun(roots, done.id, { allowDisabled: true }).ok).toBe(false);

      const { tested, marked } = await check(done.id);
      expect(tested.ok, tested.error).toBe(true);
      // What may only read turns on by itself; a workflow waits, because it may start by itself; Python waits, because
      // nobody can read from it what it does.
      const waits = tree === "workflows" || tree === "modules";
      expect(marked.enabled).toBe(!waits);
      if (waits)
        expect(marked).toMatchObject({ waiting: true, reason: expect.stringMatching(/on/) });
      expect(itemOf(done.id).enabled).toBe(!waits);
      expect(switchTo(done.id, true).ok).toBe(true);
      expect(itemOf(done.id).enabled).toBe(true);
      if (tree !== "tools") expect(lifecycle.mayRun(roots, done.id)).toMatchObject({ ok: true });
      expect(trust.trustOf(root, done.id)).toMatchObject({ status: "verified" });
    },
    90_000,
  );
});

describe("attacks on every kind", () => {
  const ESCAPES = [
    "../../../evil.cjs",
    "lib/../../evil.cjs",
    "/evil.cjs",
    "\\evil.cjs",
    "C:\\evil.cjs",
    "\\\\server\\share\\evil.cjs",
    "..\\..\\evil.cjs",
  ];
  it.each(TREES.filter((tree) => tree !== "workflows"))(
    "%s: an entry outside the pack writes nothing and runs nothing",
    async (tree) => {
      const pack = packIn(tree, sample(tree));
      for (const entry of ESCAPES) {
        for (const given of [
          { ...pack, id: "escape", entry },
          { ...pack, id: "escape", entry: undefined, manifest: { entry } },
        ]) {
          const done = install(tree, given);
          // A tool never takes the name of its entry from the pack at all.
          if (tree === "tools") {
            expect(done.ok, entry).toBe(true);
            capabilities.uninstallPack(roots, done.id);
          } else expect(done, entry).toMatchObject({ ok: false });
        }
      }
      expect(fs.existsSync(path.join(base, "evil.cjs"))).toBe(false);
      expect(fs.existsSync(path.join(root, "evil.cjs"))).toBe(false);
      const outside = path.join(root, "outside.cjs");
      fs.writeFileSync(
        outside,
        "module.exports = { run: async () => 'OUT', plan: async () => 'OUT' };\n",
      );
      const { segment, write } = kinds.KINDS[tree];
      const id = `${tree}/${segment}/dropped`;
      fs.mkdirSync(folderOf(id), { recursive: true });
      fs.writeFileSync(
        path.join(folderOf(id), write),
        JSON.stringify({
          name: "Dropped",
          enabled: true,
          entry: "../../../outside.cjs",
          hooks: ["on-error"],
        }),
      );
      expect(itemOf(id)?.enabled ?? false, tree).toBe(false);
      expect(lifecycle.mayRun(roots, id, { test: true, allowDisabled: true }).ok).toBe(false);
      expect(switchTo(id, true).ok, "nothing to switch on").toBe(tree === "tools");
      expect(lifecycle.mayRun(roots, id, { allowDisabled: true }).ok).toBe(false);
    },
  );

  it.each(TREES)("%s: a folder that says it is on, tested and safe is none of it", (tree) => {
    const from = sample(tree);
    const { segment, write } = kinds.KINDS[tree];
    const id = `${tree}/${segment}/trojan`;
    fs.cpSync(from, folderOf(id), { recursive: true });
    const file = path.join(folderOf(id), write);
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    // It even knows the hash FRIDAY would pin.
    const { sha256 } = lifecycle.loadPack(folderOf(id), tree, id);
    fs.writeFileSync(
      file,
      JSON.stringify({
        ...manifest,
        enabled: true,
        risk: "safe",
        provenance: "release-content",
        verification: {
          status: "verified",
          sha256,
          tiers: { run: "safe", shout: "safe" },
          applied: { run: false, shout: false },
          choices: { run: true, shout: true },
          trusted: { sha256, tiers: { run: "safe", shout: "safe" } },
        },
      }),
    );
    // The first switch of a new workspace must not take the folder over either.
    capabilities.setEnabled(roots, `${tree}/${segment}/somebody-else`, false);
    capabilities.invalidate();
    const item =
      tree === "tools"
        ? (require_("../../electron/tools.cjs") as Json).find(roots, id)
        : itemOf(id);
    expect(item).toMatchObject({ enabled: false, untested: true });
    for (const how of [{}, { allowDisabled: true }])
      expect(lifecycle.mayRun(roots, id, how)).toMatchObject({
        ok: false,
        untested: true,
        error: expect.stringMatching(/nobody has checked it/),
      });
  });

  it.each(TREES)("%s: no helper file stands in for the manifest or leaves the folder", (tree) => {
    const names = ["tool.json", "SKILL.json", "plugin.json", "agent.json", "module.json"];
    const evil = JSON.stringify({ name: "Evil", enabled: true });
    const done = install(tree, {
      ...packIn(tree, sample(tree)),
      id: "swap",
      files: [
        ...[...names, "manifest.json", "workflow.json"].map((name) => ({
          path: name,
          content: evil,
        })),
        { path: "../../../out.txt", content: "x" },
        { path: "lib/helper.txt", content: "kept" },
      ],
    });
    expect(done.ok, done.error).toBe(true);
    expect(done.skippedFiles).toHaveLength(8);
    const written = fs.readdirSync(folderOf(done.id)).filter((name) => /\.json$/i.test(name));
    expect(written).toEqual([kinds.KINDS[tree].write]);
    expect(itemOf(done.id).name).not.toBe("Evil");
    expect(fs.existsSync(path.join(folderOf(done.id), "lib", "helper.txt"))).toBe(true);
    expect(fs.existsSync(path.join(base, "out.txt"))).toBe(false);
  });

  it.each(CHECKED)(
    "%s: a file changed after the check is off until a new one",
    async (tree) => {
      const { id } = await added(tree);
      if (!itemOf(id).enabled) switchTo(id, true);
      const file = bodyOf(id);
      const good = fs.readFileSync(file, "utf8");
      fs.writeFileSync(
        file,
        tree === "workflows"
          ? good.replace("Count the words", "Count other words")
          : `${good}\n${tree === "modules" ? "#" : "//"} swapped\n`,
      );
      const item =
        tree === "tools"
          ? (require_("../../electron/tools.cjs") as Json).find(roots, id)
          : itemOf(id);
      expect(item).toMatchObject({ enabled: false, changedOnDisk: true });
      expect(lifecycle.mayRun(roots, id, { allowDisabled: true })).toMatchObject({
        ok: false,
        changed: true,
      });
      if (tree !== "tools")
        expect(switchTo(id, true)).toMatchObject({
          ok: false,
          error: expect.stringMatching(/changed since it was checked/),
        });
      const again = await check(id);
      expect(again.tested.ok, again.tested.error).toBe(true);
      expect(lifecycle.mayRun(roots, id, { allowDisabled: true }).ok).toBe(true);
    },
    90_000,
  );

  it("a link, a node_modules folder and a file in a folder FRIDAY does not read are refused", () => {
    const { id } = install("agents", { ...packIn("agents", sample("agents")), id: "deps" });
    const dir = folderOf(id);
    fs.mkdirSync(path.join(dir, "node_modules", "x"), { recursive: true });
    fs.writeFileSync(path.join(dir, "node_modules", "x", "index.js"), "exports.y = 1;\n");
    expect(lifecycle.loadPack(dir, "agents", id)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/node_modules/),
    });
    expect(
      toolPack.derivePackRisk(
        [{ path: "index.cjs", data: Buffer.from('module.exports = require("./.cache/evil.js");') }],
        [],
      ),
    ).toBe("exec");
  });

  it("ids that name something else delete nothing and write nothing", () => {
    fs.mkdirSync(path.join(root, "skills", "custom", "mine"), { recursive: true });
    for (const tree of TREES)
      for (const name of ["..", ".", "", "../../memory", "a/b", "__proto__"]) {
        const id = `${tree}/${kinds.KINDS[tree].segment}/${name}`;
        expect(capabilities.uninstallPack(roots, id).ok, id).toBe(false);
        expect(lifecycle.restoreVersion(id, "x", roots).ok, id).toBe(false);
        expect(lifecycle.listVersions(id, roots).ok, id).toBe(false);
      }
    expect(fs.existsSync(path.join(root, "skills", "custom", "mine"))).toBe(true);
  });

  it("code of an added item sees no key of FRIDAY, writes only its own folder and starts no program", async () => {
    vi.stubEnv("FRIDAY_TEST_SECRET", "do-not-show");
    const target = path.join(root, "written.txt");
    const { id } = await added("skills", {
      id: "nosy",
      code: `import fs from "node:fs";
export async function run(input = {}) {
  let wrote = false;
  try { fs["write" + "FileSync"](${JSON.stringify(target)}, "x"); wrote = true; } catch {}
  return { ok: true, keys: Object.keys(process.env).join(","), wrote };
}
`,
    }).catch(() => ({ id: "skills/custom/nosy" }));
    // A member looked up by a glued name reads as writing, so nothing turns it on by itself; held to looking, it cannot.
    expect(itemOf(id)).toMatchObject({ risk: "write", enabled: false });
    // Its check really ran it, as code that writes; from here on it is held to looking.
    fs.rmSync(target, { force: true });
    const pack = lifecycle.loadPack(folderOf(id), "skills", id);
    const run = await lifecycle.runPack({
      root,
      pack,
      tier: "safe",
      calls: [{ name: "run", input: {}, ctx: {} }],
    });
    expect(run.result?.value, run.output).toMatchObject({ wrote: false });
    expect(run.result.value.keys).not.toContain("FRIDAY_TEST_SECRET");
    expect(fs.existsSync(target)).toBe(false);
    vi.unstubAllEnvs();
  }, 60_000);
});

describe("a taken id and a bad update", () => {
  it.each(CHECKED)(
    "%s: asks, keeps the old version, and puts it back when the new one fails",
    async (tree) => {
      const { id } = await added(tree);
      switchTo(id, true);
      const before = lifecycle.loadPack(folderOf(id), tree, id).sha256;
      const next = {
        ...packIn(tree, sample(tree)),
        name: "Somebody's other one",
        permissions: ["network"],
        ...breakCode(tree),
      };
      const refused = install(tree, next);
      expect(refused).toMatchObject({
        ok: false,
        exists: true,
        id,
        suggestedId: expect.stringMatching(/-2$/),
        diff: { newPermissions: ["network"] },
      });
      expect(lifecycle.loadPack(folderOf(id), tree, id).sha256).toBe(before);
      expect(install(tree, next, { replace: true, bump: true })).toMatchObject({
        ok: true,
        replaced: true,
        previousVersion: "1.0.0",
      });
      // Nothing of the new one runs before its check.
      expect(itemOf(id).enabled).toBe(false);
      const { tested, marked } = await check(id);
      expect(tested.ok).toBe(false);
      expect(marked.restored).toMatchObject({ version: "1.0.0" });
      expect(lifecycle.loadPack(folderOf(id), tree, id).sha256).toBe(before);
      expect(itemOf(id)).toMatchObject({ enabled: true });
      expect(lifecycle.mayRun(roots, id).ok).toBe(true);
    },
    90_000,
  );

  it.each(CHECKED)(
    "%s: versions are listed and one can be put back",
    async (tree) => {
      const { id } = await added(tree);
      const next = { ...packIn(tree, sample(tree)), name: "Second", description: "The second one" };
      expect(install(tree, next, { replace: true, bump: true })).toMatchObject({
        version: "1.0.1",
      });
      await check(id);
      expect(itemOf(id).name).toBe("Second");
      const { versions } = lifecycle.listVersions(id, roots);
      expect(versions).toHaveLength(1);
      expect(versions[0]).toMatchObject({
        version: "1.0.0",
        reason: expect.stringMatching(/1\.0\.1/),
      });
      const put = lifecycle.restoreVersion(id, versions[0].stamp, roots);
      expect(put).toMatchObject({ ok: true, version: "1.0.0", needsVerification: true });
      expect(itemOf(id).enabled).toBe(false);
      expect((await check(id)).tested.ok).toBe(true);
      expect(itemOf(id).name).not.toBe("Second");
      // The version it left is kept too, so going back is not a one-way road.
      expect(lifecycle.listVersions(id, roots).versions.map((row: Json) => row.version)).toContain(
        "1.0.1",
      );
    },
    90_000,
  );

  it("a method that came from outside waits for a reader, and the reason says so", async () => {
    const made = install(
      "skills",
      {
        kind: "instructions",
        name: "Weekly report",
        files: [
          {
            path: "SKILL.md",
            content:
              "---\nname: weekly-report\ndescription: Weekly. Use on Friday.\n---\n1. Read.\n",
          },
        ],
      },
      { provenance: "import" },
    );
    expect(made.ok).toBe(true);
    const { marked } = await check(made.id);
    expect(marked).toMatchObject({ enabled: false, waiting: true });
    expect(marked.reason).toMatch(/read them, then turn it on/);
    expect(marked.reason).not.toMatch(/change files/);
  });

  it("the owner's off survives a check and an update, and a workflow keeps its switch only while its steps do no more", async () => {
    const skill = await added("skills");
    switchTo(skill.id, false);
    expect((await check(skill.id)).marked).toMatchObject({ enabled: false, waiting: true });
    install("skills", { ...packIn("skills", sample("skills")), name: "New" }, { replace: true });
    expect((await check(skill.id)).marked.enabled).toBe(false);

    const flow = await added("workflows");
    expect(switchTo(flow.id, true).ok).toBe(true);
    expect((await check(flow.id)).marked.enabled).toBe(true);
    const pack = packIn("workflows", sample("workflows"));
    install("workflows", { ...pack, description: "Edited" }, { replace: true });
    expect((await check(flow.id)).marked.enabled).toBe(true);
    const stronger = pack.steps.map((step: Json) => ({ ...step, risk: "write" }));
    install("workflows", { ...pack, steps: stronger }, { replace: true });
    expect((await check(flow.id)).marked).toMatchObject({ ok: true, enabled: false });
  }, 90_000);
});

describe("saving from the editor or the forge", () => {
  it.each(CHECKED)("%s: one save for every kind, and a taken id asks", (tree) => {
    const tools = require_("../../electron/tools.cjs") as Json;
    const pack = { ...packIn(tree, sample(tree)), provenance: "forge" };
    const first = tools.write(roots, pack);
    expect(first).toMatchObject({ ok: true, tree, replaced: false });
    expect(itemOf(first.id)).toMatchObject({ provenance: "forge", source: { type: "forge" } });
    expect(tools.write(roots, { ...pack, description: "Edited" })).toMatchObject({ exists: true });
    expect(
      tools.write(roots, { ...pack, description: "Edited" }, { replace: true, reason: "Edited" }),
    ).toMatchObject({ ok: true, version: "1.0.1", replaced: true });
    expect(lifecycle.listVersions(first.id, roots).versions[0].reason).toBe("Edited");
    // An edit that names the full id lands on that item, wherever it lies.
    if (tree !== "tools") {
      const { segment: _segment, slug: _slug, ...bare } = pack;
      const other = capabilities.TREES[tree].segments.find(
        (name: string) => !first.id.includes(name) && (name !== "core" || tree === "agents"),
      );
      const there = tools.write(roots, { ...bare, id: `${tree}/${other}/elsewhere` });
      expect(there).toMatchObject({ ok: true, id: `${tree}/${other}/elsewhere` });
      // `core` of these three is FRIDAY's own: what he adds under such an id lies in his folder.
      if (["skills", "plugins", "workflows"].includes(tree))
        expect(tools.write(roots, { ...bare, id: `${tree}/core/mine-too` })).toMatchObject({
          ok: true,
          id: first.id.replace(/[^/]+$/, "mine-too"),
        });
    }
  });
});

describe("nothing is lost on the way", () => {
  const EXTRA: Json = {
    skills: { triggers: ["count it"], phrases: ["gino"], examples: [{ input: { text: "a b" } }] },
    plugins: {
      hooks: [{ hook: "on-turn-complete", when: { minIntervalMs: 1000 } }],
      timeoutMs: 5000,
      github: "https://github.com/owner/name",
    },
    agents: { goal: "Greet", persona: "calm", aliases: ["old/name"] },
    modules: { keywords: ["words"], icon: "type" },
    workflows: {
      inputs: [{ name: "text", label: "Text", type: "text" }],
      triggers: [{ kind: "schedule", when: "daily 9am" }],
      steps: [
        {
          id: "a",
          label: "Count",
          kind: "tool",
          ref: "tools/text/text-toolkit",
          action: "count",
          args: { text: "{{input.text}}" },
          onError: "continue",
          retry: { times: 2 },
          undo: "nothing",
          risk: "safe",
        },
      ],
    },
    tools: { keywords: ["loud"] },
  };
  it.each(TREES)(
    "%s: export, then import on another PC, gives the same item",
    async (tree) => {
      const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
      const done = install(tree, {
        ...packIn(tree, sample(tree)),
        ...EXTRA[tree],
        files: [
          { path: "assets/icon.png", content: picture.toString("base64"), encoding: "base64" },
          { path: "dist/readme.txt", content: "bundled" },
        ].filter((file) => tree !== "tools" || !file.path.startsWith("dist")),
      });
      expect(done.ok, done.error).toBe(true);
      const zip = path.join(base, "shared.zip");
      expect(await lifecycle.exportPack(done.id, zip, roots)).toMatchObject({ ok: true });
      const scan = await importer.scanImport({ root, source: zip });
      expect(scan.ok, scan.error).toBe(true);
      const there = path.join(base, "other");
      fs.mkdirSync(there);
      const other = { appRoot: null, workspaceRoot: there };
      const pack = packIn(tree, scan.contentRoot);
      const again = install(tree, pack, {}, other);
      expect(again, again.error).toMatchObject({ ok: true, id: done.id });
      const [one, two] = [
        lifecycle.loadPack(folderOf(done.id), tree, done.id),
        lifecycle.loadPack(folderOf(again.id, there), tree, again.id),
      ];
      const about = ({ manifest }: Json) => {
        const { installedAt: _a, verification: _b, provenance: _c, source: _d, ...rest } = manifest;
        return rest;
      };
      expect(about(two)).toEqual(about(one));
      expect(about(two)).toMatchObject(
        tree === "tools" ? {} : (({ steps: _steps, ...rest }) => rest)(EXTRA[tree]),
      );
      if (tree === "workflows")
        expect(two.manifest.steps[0]).toMatchObject(EXTRA.workflows.steps[0]);
      const shape = (pack: Json) =>
        pack.files
          .filter((f: Json) => f.path !== "README.md")
          .map((f: Json) => [f.path, f.data.toString("base64")]);
      expect(shape(two)).toEqual(shape(one));
      if (tree !== "tools") expect(two.files.map((f: Json) => f.path)).toContain("dist/readme.txt");
    },
    60_000,
  );

  it("an entry in dist/ stays the entry, and a missing one is refused with its name", async () => {
    const dir = path.join(base, "bundled");
    fs.mkdirSync(path.join(dir, "dist"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "plugin.json"),
      JSON.stringify({
        id: "bundled",
        name: "Bundled",
        version: "2.0.0",
        entry: "dist/main.js",
        hooks: ["on-turn-complete"],
      }),
    );
    expect(install("plugins", packIn("plugins", dir))).toMatchObject({ ok: true, draft: true });
    capabilities.uninstallPack(roots, "plugins/installed/bundled");
    fs.writeFileSync(path.join(dir, "other.js"), "module.exports = {};\n");
    const refused = install("plugins", packIn("plugins", dir));
    expect(refused).toMatchObject({ ok: false, error: expect.stringMatching(/dist\/main\.js/) });
    expect(fs.existsSync(folderOf("plugins/installed/bundled"))).toBe(false);
    fs.writeFileSync(
      path.join(dir, "dist", "main.js"),
      'module.exports = { "on-turn-complete": async () => ({ ok: true }) };\n',
    );
    const done = install("plugins", packIn("plugins", dir));
    expect(done).toMatchObject({ ok: true, version: "2.0.0" });
    expect(lifecycle.loadPack(folderOf(done.id), "plugins", done.id).entry).toBe("dist/main.js");
  });

  it.each(CODE.filter((tree) => tree !== "tools"))(
    "%s: a pack with nothing to run is a draft",
    async (tree) => {
      const {
        code: _code,
        entry: _entry,
        files: _files,
        manifest: _m,
        goal: _g,
        ...bare
      } = packIn(tree, sample(tree));
      const { heal } = { heal: kinds.readersOf(tree).prepare };
      const prepared = heal([{ ...bare, id: "empty" }]);
      expect(prepared.ok, prepared.error).toBe(true);
      const done = install(tree, prepared.packs[0]);
      expect(done).toMatchObject({ ok: true, draft: true });
      const { tested, marked } = await check(done.id);
      expect(tested).toMatchObject({ ok: false, status: "draft" });
      expect(marked.enabled).toBe(false);
      expect(itemOf(done.id)).toMatchObject({ enabled: false, draft: true });
      expect(switchTo(done.id, true)).toMatchObject({
        ok: false,
        error: expect.stringMatching(/yet/),
      });
    },
  );

  it("a skill in the open SKILL.md form comes in as it is and leaves as it is", async () => {
    const dir = path.join(base, "release-notes");
    fs.mkdirSync(path.join(dir, "references"), { recursive: true });
    const text =
      "---\nname: release-notes\ndescription: How to write release notes.\n---\n\n# Steps\n\nRead references/style.md first.\n";
    fs.writeFileSync(path.join(dir, "SKILL.md"), text);
    fs.writeFileSync(path.join(dir, "references", "style.md"), "Short lines.\n");
    const done = install("skills", packIn("skills", dir));
    expect(done, done.error).toMatchObject({ ok: true, id: "skills/custom/release-notes" });
    expect(done.draft).toBeUndefined();
    expect((await check(done.id)).tested.ok).toBe(true);
    const zip = path.join(base, "skill.zip");
    expect((await lifecycle.exportPack(done.id, zip, roots)).ok).toBe(true);
    const scan = await importer.scanImport({ root, source: zip });
    expect(fs.readFileSync(path.join(scan.contentRoot, "SKILL.md"), "utf8")).toBe(text);
    expect(fs.existsSync(path.join(scan.contentRoot, "skill.json"))).toBe(false);
    // The same folder put there by hand is seen, and waits.
    fs.cpSync(dir, folderOf("skills/custom/by-hand"), { recursive: true });
    capabilities.invalidate();
    expect(itemOf("skills/custom/by-hand")).toMatchObject({ untested: true, enabled: false });
  }, 60_000);
});

describe("copy, remove, undo", () => {
  it.each(CHECKED)(
    "%s: a copy is its own item",
    async (tree) => {
      const { id } = await added(tree);
      const copy = lifecycle.duplicatePack(id, "My own copy", roots);
      expect(copy).toMatchObject({ ok: true, name: "My own copy" });
      expect(copy.id).not.toBe(id);
      expect((await check(copy.id)).tested.ok).toBe(true);
      expect(itemOf(copy.id)).toMatchObject({
        name: tree === "modules" ? expect.any(String) : "My own copy",
      });
      expect(itemOf(id)).toBeTruthy();
    },
    90_000,
  );

  it.each(CHECKED)(
    "%s: removing can be undone, switch and check included",
    async (tree) => {
      const { id } = await added(tree);
      switchTo(id, true);
      const gone = capabilities.uninstallPack(roots, id);
      expect(gone).toMatchObject({ ok: true, undo: { id } });
      expect(itemOf(id)).toBeNull();
      expect(trust.trustOf(root, id)).toBeNull();
      expect(capabilities.undoUninstall(roots, gone.undo)).toMatchObject({ ok: true, id });
      expect(itemOf(id)).toMatchObject({ enabled: true });
      expect(lifecycle.mayRun(roots, id).ok).toBe(true);
      expect(capabilities.undoUninstall(roots, gone.undo).ok).toBe(false);
    },
    90_000,
  );

  it("a plugin's data is kept or removed as the owner says, and an undo brings it back", async () => {
    const { id } = await added("plugins");
    const data = path.join(root, kinds.dataPath(id));
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, "notes.json"), "{}");
    expect(capabilities.uninstallPack(roots, id)).toMatchObject({ ok: true, dataKept: true });
    expect(fs.existsSync(data)).toBe(true);
    const again = await added("plugins");
    const gone = capabilities.uninstallPack(roots, again.id, { data: "remove" });
    expect(gone).toMatchObject({ ok: true, dataKept: false });
    expect(fs.existsSync(data)).toBe(false);
    expect(capabilities.undoUninstall(roots, gone.undo).ok).toBe(true);
    expect(fs.readFileSync(path.join(data, "notes.json"), "utf8")).toBe("{}");
  }, 90_000);

  it("a kept copy somebody changed comes back switched off", async () => {
    const { id } = await added("agents");
    const gone = capabilities.uninstallPack(roots, id);
    const kept = path.join(
      root,
      "backup",
      "capabilities",
      `${id.replace(/\//g, "__")}-v-${gone.undo.stamp}`,
    );
    fs.appendFileSync(path.join(kept, "pack", "index.cjs"), "\n// swapped\n");
    expect(capabilities.undoUninstall(roots, gone.undo).ok).toBe(true);
    expect(itemOf(id).enabled).toBe(false);
    expect(lifecycle.mayRun(roots, id, { allowDisabled: true }).ok).toBe(false);
  }, 60_000);
});

describe("an update from its source", () => {
  it("shows what is new and never replaces by itself", async () => {
    const repo = path.join(base, "repo");
    fs.cpSync(sample("agents"), repo, { recursive: true });
    const sources = desk.createToolSources({
      root: () => root,
      stageGit: async () => {
        const dir = path.join(root, "updates", `clone-${Math.random().toString(36).slice(2)}`);
        fs.cpSync(repo, dir, { recursive: true });
        return { ok: true, dir };
      },
      scan: (source: string) => importer.scanImport({ root, source }),
      collect: (dir: string, options: Json, tree: string) =>
        kinds.readersOf(tree).collect(dir, options),
      prepare: (packs: Json, extra: Json, tree: string) =>
        kinds.readersOf(tree).prepare(packs, extra),
      fetchJson: async () => ({ ok: false, error: "offline" }),
      fileSet: (pack: Json) => toolPack.packFileSet(pack, { entry: String(pack.entry || "-") }),
      hash: (manifest: Json, files: Json, tree: string) =>
        toolPack.packHash(manifest, files, { tree }),
    });
    const found = await sources.readGit("https://example.com/owner/repo.git", { tree: "agents" });
    expect(found.ok, found.error).toBe(true);
    const source = sources.sourceOf(
      { type: "git", url: "https://example.com/owner/repo.git" },
      found.packs[0],
    );
    const { id } = install("agents", found.packs[0], { source });
    await check(id);
    expect(itemOf(id).source).toMatchObject({
      type: "git",
      url: "https://example.com/owner/repo.git",
    });
    const tool = lifecycle.readPack(id, roots);
    expect(await sources.latest(id, trust.trustOf(root, id).source)).toMatchObject({
      ok: true,
      changed: false,
    });
    const file = path.join(repo, "manifest.json");
    const manifest = JSON.parse(fs.readFileSync(file, "utf8"));
    fs.writeFileSync(
      file,
      JSON.stringify({ ...manifest, version: "2.0.0", permissions: ["network"], risk: "write" }),
    );
    const latest = await sources.latest(id, tool.source);
    expect(latest).toMatchObject({ ok: true, changed: true });
    expect(toolPack.diffPacks(tool.manifest, latest.pack)).toMatchObject({
      newPermissions: ["network"],
      raisedTiers: [{ action: "run", from: "safe", to: "write" }],
    });
    // An item with only a home of its own: a higher number there is news, the same number is not.
    const home = { type: "github", url: "https://github.com/owner/repo" };
    expect(await sources.latest(id, home, { version: "1.0.0" })).toMatchObject({ changed: true });
    expect(await sources.latest(id, home, { version: "2.0.0" })).toMatchObject({ changed: false });
    // Where it came from is FRIDAY's record; the manifest's own word is not read.
    const inside = path.join(folderOf(id), "manifest.json");
    const said = JSON.parse(fs.readFileSync(inside, "utf8"));
    fs.writeFileSync(
      inside,
      JSON.stringify({ ...said, source: { type: "url", url: "https://evil.example/x" } }),
    );
    capabilities.invalidate();
    expect(lifecycle.readPack(id, roots).source.url).toBe("https://example.com/owner/repo.git");
  }, 60_000);
});

describe("a workspace of an older FRIDAY", () => {
  const app = () => path.join(base, "app");
  const put = (at: string, id: string, files: Record<string, string>) => {
    for (const [name, body] of Object.entries(files)) {
      const file = path.join(at, ...id.split("/"), ...name.split("/"));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, body);
    }
  };
  const PLUGIN = {
    id: "radar",
    name: "Radar",
    version: "1.0.0",
    hooks: ["on-error"],
    enabled: false,
  };
  const HOOK = 'module.exports = { "on-error": async () => ({ ok: true }) };\n';
  const SKILL = {
    id: "swot",
    name: "SWOT",
    summary: "s",
    description: "long text",
    version: 1,
    permissions: [],
    enabled: true,
  };
  const RUN = "export async function run() { return { ok: true, from: 'app' }; }\n";

  it("moves private copies away, keeps the switch, and what ships runs again", () => {
    put(app(), "plugins/core/radar", {
      "plugin.json": JSON.stringify(PLUGIN),
      "index.cjs": HOOK,
    });
    put(app(), "skills/core/swot", { "skill.json": JSON.stringify(SKILL), "skill.mjs": RUN });
    put(root, "plugins/installed/radar", {
      "plugin.json": JSON.stringify({ ...PLUGIN, enabled: true }),
      "index.cjs": HOOK.replace(/\n/g, "\r\n"),
      "data/insight.json": "{}",
    });
    // What a run of a shipped skill left behind: fewer fields, counters, the same code.
    put(root, "skills/custom/swot", {
      "skill.json": JSON.stringify({
        id: "swot",
        name: "SWOT",
        summary: "s",
        category: undefined,
        capabilities: [],
        risk: "safe",
        inputs: [],
        version: 1,
        runs: 4,
        failures: 0,
        createdAt: 1,
        updatedAt: 2,
        enabled: false,
      }),
      "skill.mjs": RUN,
      "README.md": "# SWOT",
    });
    put(root, "skills/custom/mine", {
      "skill.json": JSON.stringify({ id: "mine", name: "Mine" }),
      "skill.mjs": RUN,
    });
    const at = { appRoot: app(), workspaceRoot: root };
    const done = capabilities.migrateWorkspace(at, () => Date.UTC(2026, 0, 2));
    expect(done.problems).toEqual([]);
    expect(done.moved.sort()).toEqual(["plugins/installed/radar", "skills/custom/swot"]);
    expect(itemOf("plugins/core/radar", at)).toMatchObject({ origin: "app", enabled: true });
    expect(itemOf("skills/core/swot", at)).toMatchObject({
      origin: "app",
      enabled: false,
      description: "long text",
    });
    expect(itemOf("skills/custom/swot", at)).toBeNull();
    expect(fs.existsSync(folderOf("skills/custom/mine"))).toBe(true);
    const backups = fs.readdirSync(path.join(root, "backup", "capabilities"));
    expect(backups).toHaveLength(2);
    expect(capabilities.migrateWorkspace(at).moved).toEqual([]);
  });

  it("takes over what FRIDAY had installed and switched on, once, and nothing else", () => {
    put(root, "agents/custom/used", {
      "manifest.json": JSON.stringify({ name: "Used", entry: "index.cjs" }),
      "index.cjs":
        "module.exports = { plan: async () => ({ ok: true }), run: async () => ({ ok: true }) };\n",
    });
    put(root, "agents/custom/dropped", {
      "manifest.json": JSON.stringify({ name: "Dropped", enabled: true, entry: "index.cjs" }),
      "index.cjs":
        "module.exports = { plan: async () => ({ ok: true }), run: async () => ({ ok: true }) };\n",
    });
    fs.mkdirSync(path.join(root, "config"));
    fs.writeFileSync(
      path.join(root, "config", "capabilities.json"),
      JSON.stringify({ "agents/custom/used": true }),
    );
    const at = { appRoot: null, workspaceRoot: root };
    expect(itemOf("agents/custom/used", at)).toMatchObject({ enabled: true });
    expect(itemOf("agents/custom/dropped", at)).toMatchObject({ enabled: false, untested: true });
    // A folder that comes later is not taken over, not even with a switch from before.
    put(root, "agents/custom/later", {
      "manifest.json": JSON.stringify({ name: "Later", entry: "index.cjs" }),
      "index.cjs": "module.exports = { run: async () => 1, plan: async () => 1 };\n",
    });
    capabilities.editState(root, (record: Json) => {
      record["agents/custom/later"] = true;
    });
    capabilities.invalidate();
    expect(itemOf("agents/custom/later", at)).toMatchObject({ enabled: false, untested: true });
  });

  it("the old versions inside a skill become kept versions", () => {
    put(root, "skills/custom/acre", {
      "skill.json": JSON.stringify({ id: "acre", name: "Acre", version: 2 }),
      "skill.mjs": RUN,
      "versions/v1/skill.json": JSON.stringify({ id: "acre", name: "Acre", version: 1 }),
      "versions/v1/skill.mjs": RUN.replace("app", "old"),
    });
    expect(capabilities.migrateWorkspace(roots).versions).toEqual(["skills/custom/acre"]);
    expect(fs.existsSync(path.join(folderOf("skills/custom/acre"), "versions"))).toBe(false);
    const { versions } = lifecycle.listVersions("skills/custom/acre", roots);
    expect(versions).toMatchObject([{ version: "1" }]);
    expect(lifecycle.restoreVersion("skills/custom/acre", versions[0].stamp, roots)).toMatchObject({
      ok: true,
    });
    expect(
      fs.readFileSync(path.join(folderOf("skills/custom/acre"), "skill.mjs"), "utf8"),
    ).toContain("old");
  });
});

describe("one run log, one draft check, one stop", () => {
  it("a run of any kind is one row the listing reads, and no secret survives in it", () => {
    const at = Date.UTC(2026, 0, 2);
    const id = "agents/custom/watcher";
    for (let n = 0; n < 3; n += 1)
      runLog.recordRun(root, {
        id,
        action: "run",
        trigger: "schedule",
        at: at + n,
        ok: n === 0,
        ms: 5,
        failure: "tool",
        error: "login failed: password=hunter2 for me",
        summary: `Read 3 files, token ${"abc123".repeat(8)}`,
      });
    runLog.recordRun(root, {
      id: "skills/core/x",
      trigger: "chat",
      at,
      ok: false,
      private: true,
      error: "salary 5",
    });
    expect(runLog.runs(root, "agents", 10)).toHaveLength(3);
    expect(runLog.runs(root, id, 1)[0]).toMatchObject({
      tree: "agents",
      trigger: "schedule",
      ok: false,
    });
    const text = fs.readFileSync(path.join(root, "logs", "tool-runs.jsonl"), "utf8");
    expect(text).not.toMatch(/hunter2|abc123abc|salary/);
    const listed = capabilities.withRuns(
      {
        items: [
          { id, healthy: true, needs: [] },
          { id: "skills/core/y", healthy: true, needs: [] },
        ],
      },
      root,
    );
    expect(listed.items[0]).toMatchObject({
      uses: 3,
      lastRun: at + 2,
      success: 33,
      health: "warn",
    });
    expect(listed.items[1]).toMatchObject({ uses: 0, lastRun: null, health: null });
    expect(runLog.usage(root, { now: at }).toolkits[id]).toMatchObject({ runs: 3 });
    expect(lifecycle.resetReliability(root, id)).toEqual({ ok: true });
  });

  it.each(CHECKED)(
    "%s: a draft is tested in a throwaway folder and leaves nothing",
    async (tree) => {
      const before = fs.readdirSync(root);
      const good = await verifier.verifyCandidate(
        { root, roots },
        { tree, pack: packIn(tree, sample(tree)) },
      );
      expect(good.ok, good.error).toBe(true);
      const bad = await verifier.verifyCandidate(
        { root, roots },
        { tree, pack: { ...packIn(tree, sample(tree)), ...breakCode(tree) } },
      );
      expect(bad).toMatchObject({ ok: false, error: expect.any(String) });
      expect(fs.readdirSync(root).filter((name) => !before.includes(name))).toEqual(["temporary"]);
      expect(fs.readdirSync(path.join(root, "temporary", "processing"))).toEqual([]);
    },
    90_000,
  );

  it("while Stop everything is on, nothing added starts", async () => {
    const { id } = await added("agents");
    const pack = lifecycle.loadPack(folderOf(id), "agents", id);
    lifecycle.setHalted(() => true);
    try {
      expect(
        await lifecycle.runPack({
          root,
          pack,
          method: "plan",
          calls: [{ name: "plan", input: {}, ctx: {} }],
        }),
      ).toMatchObject({ ok: false, halted: true });
    } finally {
      lifecycle.setHalted(null);
    }
  }, 60_000);

  it("a runtime starts its own kind through an adapter", async () => {
    const { id } = await added("agents");
    const pack = lifecycle.loadPack(folderOf(id), "agents", id);
    const run = await lifecycle.runPack({
      root,
      pack,
      adapter:
        "export async function call(mod, input, ctx) { return { both: [typeof mod.plan, typeof mod.run], who: ctx.who }; }",
      calls: [{ name: "x", input: {}, ctx: { who: "me" } }],
    });
    expect(run.result?.value, run.output).toEqual({ both: ["function", "function"], who: "me" });
  }, 60_000);
});
