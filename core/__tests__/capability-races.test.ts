/**
 * The shared runtime of all six kinds under bad luck and bad intent, on a real temporary FRIDAY folder and through the
 * real sandbox: two runs at once, Stop in the middle, a file swapped and a version replaced while it runs, a damaged
 * record of switches or of trust, a pack far too large, a name in Hindi, and FRIDAY ending in the middle of an install.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Json = any;
const require_ = createRequire(import.meta.url);
const load = (name: string) => require_(`../../electron/${name}.cjs`) as Json;
const kinds = load("capability-kinds");
const lifecycle = load("tool-lifecycle");
const capabilities = load("capabilities");
const trust = load("capability-trust");
const runLog = load("capability-runs");
const verifier = load("capability-verify");
const engines = load("sandbox-engines");
const appLifecycle = load("app-lifecycle");
const tools = load("tools");
const skills = load("skills");
const agents = load("agents");
const modules = load("modules");
const plugins = load("plugins");

const TREES = ["tools", "skills", "plugins", "agents", "modules", "workflows"];
const CODE = TREES.filter((tree) => tree !== "workflows");
/** Each says its word back after a moment; "wait" never ends. `VERSION` tells which code answered. */
const WORK = `const work = async (input) => {
  if (input.word === "wait") for (;;) {}
  await new Promise((next) => setTimeout(next, 150));
  return { ok: true, said: input.word || "test", version: VERSION };
};`;
const PARAMS = { type: "object", properties: { word: { type: "string" } }, required: ["word"] };
const action = { summary: "Say it", risk: "safe", params: PARAMS, example: { word: "test" } };
const PACKS: Record<string, { entry: string; manifest: Json; code: string }> = {
  tools: {
    entry: "index.cjs",
    manifest: { schema: 2, category: "custom", actions: { say: action } },
    code: "module.exports = { run: work };",
  },
  skills: {
    entry: "skill.mjs",
    manifest: { inputs: ["word"], selfTest: { input: { word: "test" } } },
    code: "export const run = work;",
  },
  plugins: {
    entry: "index.cjs",
    manifest: {
      api: 2,
      tools: [{ name: "say", ...action }],
      selfTest: { export: "selfTest", input: {} },
    },
    code: `module.exports = { register: (ctx) => ctx.tools.register("say", work), selfTest: () => ({ ok: true }) };`,
  },
  agents: {
    entry: "index.cjs",
    manifest: { category: "custom", inputs: ["word"], selfTest: { input: { word: "test" } } },
    code: "module.exports = { plan: work, run: work };",
  },
  modules: {
    entry: "index.cjs",
    manifest: { schema: 2, title: "Echo", actions: { say: { title: "Say", ...action } } },
    code: "module.exports = { say: async (tools, args) => work(args), self_test: () => ({ ok: true }) };",
  },
  workflows: {
    entry: "",
    manifest: {
      steps: [
        {
          id: "count",
          label: "Count the words",
          kind: "tool",
          ref: "tools/text/text-toolkit",
          action: "count",
          args: { text: "one two three" },
          risk: "safe",
        },
      ],
    },
    code: "",
  },
};
const codeOf = (tree: string, version: number) =>
  tree === "workflows" ? "" : `const VERSION = ${version};\n${WORK}\n${PACKS[tree]!.code}\n`;

let base = "";
let root = "";
let roots: Json = {};
let halted = false;
let registry: Json;
beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "friday-cap-race-")));
  root = path.join(base, "FRIDAY data");
  fs.mkdirSync(root);
  roots = { appRoot: path.resolve(__dirname, "../.."), workspaceRoot: root };
  halted = false;
  lifecycle.setHalted(() => halted);
  registry = appLifecycle.createPidRegistry({ file: path.join(base, "pids.json") });
  appLifecycle.usePidRegistry(registry);
  vi.spyOn(engines, "ensureSelected").mockResolvedValue({
    id: "process",
    isolated: false,
    detail: "guarded process",
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  await plugins.stopAll("test");
  plugins.resetRuntime();
  lifecycle.setHalted(null);
  appLifecycle.usePidRegistry(null);
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const dirOf = (id: string) => path.join(root, ...id.split("/"));
const itemOf = (id: string) => capabilities.getById(roots, id);
const packOf = (tree: string, over: Json = {}, version = 1) => ({
  tree,
  id: "echo",
  name: "Echo",
  version: `${version}.0.0`,
  description: "Says a word back",
  permissions: [],
  ...PACKS[tree]!.manifest,
  ...(PACKS[tree]!.entry ? { entry: PACKS[tree]!.entry, code: codeOf(tree, version) } : {}),
  ...over,
});
const install = (tree: string, over: Json = {}, options: Json = {}, version = 1) =>
  capabilities.installPack(roots, packOf(tree, over, version), tree, options);
async function check(id: string) {
  const tested = await verifier.verifyCapability(
    { root, roots },
    { id, tree: id.split("/")[0], dir: dirOf(id) },
    { allowInstall: false },
  );
  return { tested, marked: capabilities.markVerified(roots, id, tested) };
}
async function added(tree: string, over: Json = {}) {
  const done = install(tree, over);
  expect(done.ok, done.error).toBe(true);
  const { tested } = await check(done.id);
  expect(tested.ok, `${tree}: ${tested.error}`).toBe(true);
  if (!itemOf(done.id).enabled)
    expect(capabilities.setEnabled(roots, done.id, true).ok, tree).toBe(true);
  return done.id as string;
}
/** One run of an item through the runtime of its kind: what it said, or the whole refusal. */
async function run(id: string, word: string): Promise<Json> {
  const services = { log: () => {}, isHalted: () => halted, workspaceRoot: () => root };
  const ran = await {
    tools: () => tools.invoke(roots, `${id}#say`, { word }),
    skills: () => skills.invoke(roots, id, { word }),
    plugins: () => plugins.invoke(roots, id, "say", { word }, services),
    agents: () => agents.plan(roots, id, { word }, { halted: () => halted }),
    modules: () => modules.invoke(roots, id, { action: "say", args: { word } }),
  }[id.split("/")[0]!]!();
  return ran.ok ? (ran.value ?? ran.result ?? ran) : ran;
}
const kill = () => {
  for (const row of registry.list()) appLifecycle.killProcessTree(row.pid);
};

describe.each(CODE)("%s that run", (tree) => {
  it("several at once do not mix up their answers", async () => {
    const id = await added(tree);
    const words = ["ek", "do", "तीन", "char"];
    const answers = await Promise.all(words.map((word) => run(id, word)));
    expect(answers.map((answer) => answer.said)).toEqual(words);
  }, 60_000);

  it("Stop ends one in the middle, refuses the next, and the item is fine after it", async () => {
    const id = await added(tree);
    const before = registry.list().length;
    const running = run(id, "wait");
    if (tree !== "plugins")
      await vi.waitFor(() => expect(registry.list().length).toBeGreaterThan(before), 10_000);
    else await new Promise((next) => setTimeout(next, 600));
    halted = true;
    if (tree === "plugins") await plugins.stopAll();
    lifecycle.stopRuns(kill);
    const stopped = await running;
    expect(stopped.ok, JSON.stringify(stopped)).toBe(false);
    expect(runLog.failureClass(stopped), JSON.stringify(stopped)).toBe("cancelled");
    expect(await run(id, "again")).toMatchObject({ ok: false, halted: true });
    halted = false;
    expect(await run(id, "again")).toMatchObject({ said: "again" });
  }, 60_000);

  it("a file swapped while it runs changes nothing of that run, and nothing of it runs after", async () => {
    const id = await added(tree);
    const file = path.join(dirOf(id), PACKS[tree]!.entry);
    const running = run(id, "first");
    fs.writeFileSync(file, codeOf(tree, 666));
    const first = await running;
    // It answers with the checked code, or not at all: never with the swapped one.
    if (first.ok) expect(first).toMatchObject({ said: "first", version: 1 });
    else expect(tree, JSON.stringify(first)).toBe("plugins");
    expect(await run(id, "second")).toMatchObject({ ok: false });
    expect(lifecycle.mayRun(roots, id, { allowDisabled: true })).toMatchObject({ changed: true });
    expect(itemOf(id)).toMatchObject({ changedOnDisk: true });
  }, 60_000);

  it("a new version while the old one runs: the old one ends in peace, the new one waits for its check", async () => {
    const id = await added(tree);
    const running = run(id, "old");
    await new Promise((next) => setTimeout(next, 60));
    const update = install(tree, {}, { replace: true }, 2);
    expect(update, update.error).toMatchObject({ ok: true, id, replaced: true });
    const old = await running;
    expect(old.version ?? 1, JSON.stringify(old)).toBe(1);
    expect((await run(id, "early")).ok).toBe(false);
    expect((await check(id)).tested.ok).toBe(true);
    if (!itemOf(id).enabled) capabilities.setEnabled(roots, id, true);
    expect(await run(id, "now")).toMatchObject({ said: "now", version: 2 });
    expect(lifecycle.listVersions(id, roots).versions).toHaveLength(1);
  }, 60_000);
});

describe.each(CODE)("the check of %s", (tree) => {
  const verify = (id: string) =>
    verifier.verifyCapability(
      { root, roots },
      { id, tree, dir: dirOf(id) },
      { allowInstall: false },
    );
  const may = (id: string) => lifecycle.mayRun(roots, id, { allowDisabled: true });

  it("says nothing about a file that was swapped while it went on", async () => {
    const { id } = install(tree);
    const checking = verify(id);
    fs.writeFileSync(path.join(dirOf(id), PACKS[tree]!.entry), codeOf(tree, 666));
    capabilities.markVerified(roots, id, await checking);
    expect(may(id).ok, "nobody checked the new bytes").toBe(false);
    expect((await run(id, "x")).ok).toBe(false);
    // The owner turns it on untested (a tool action by action): his yes is for exactly what is there now.
    const key = tree === "tools" ? `${id}#say` : id;
    expect(capabilities.setEnabled(roots, key, true, { explicit: true }).ok).toBe(true);
    expect(await run(id, "x")).toMatchObject({ version: 666 });
  }, 60_000);

  it("says nothing about a version that came while it went on", async () => {
    const { id } = install(tree);
    const checking = verify(id);
    expect(install(tree, {}, { replace: true }, 2).ok).toBe(true);
    capabilities.markVerified(roots, id, await checking);
    expect(may(id).ok, "the new version was never checked").toBe(false);
    expect((await check(id)).tested.ok).toBe(true);
    expect(may(id).ok).toBe(true);
  }, 60_000);

  it("two at once agree, and one that was stopped proves nothing", async () => {
    const { id } = install(tree);
    const both = await Promise.all([verify(id), verify(id)]);
    expect(both.map((one) => one.ok)).toEqual([true, true]);
    const other = install(tree, { id: "stopped", name: "Stopped" }).id;
    const checking = verify(other);
    halted = true;
    lifecycle.stopRuns(kill);
    const stopped = await checking;
    halted = false;
    if (!stopped.ok) {
      capabilities.markVerified(roots, other, stopped);
      expect(may(other).ok).toBe(false);
    }
    expect((await check(other)).tested.ok).toBe(true);
    expect(may(other).ok).toBe(true);
  }, 60_000);
});

describe.each(CODE)("%s that reach out of their folder", (tree) => {
  it("by a path in the manifest, by a link, or by a link put there later: none runs", async () => {
    const { segment, write } = kinds.KINDS[tree];
    const outside = path.join(base, "outside");
    fs.mkdirSync(outside);
    const name = PACKS[tree]!.entry;
    fs.writeFileSync(path.join(outside, name), codeOf(tree, 666));
    const drop = (slug: string, entry: string) => {
      const id = `${tree}/${segment}/${slug}`;
      fs.mkdirSync(dirOf(id), { recursive: true });
      const { code: _code, ...manifest } = packOf(tree, { id: slug, entry }) as Json;
      fs.writeFileSync(path.join(dirOf(id), write), JSON.stringify(manifest));
      return id;
    };
    const refused = async (id: string) => {
      capabilities.invalidate();
      const { tested } = await check(id);
      expect(tested.ok, id).toBe(false);
      capabilities.setEnabled(roots, id, true, { explicit: true });
      const ran = await run(id, "x");
      expect(ran.ok, `${id}: ${JSON.stringify(ran)}`).toBe(false);
      expect(JSON.stringify(ran), id).not.toContain("666");
    };
    await refused(drop("climbs", `../../../../outside/${name}`));
    await refused(drop("absolute", path.join(outside, name)));
    const later = await added(tree);
    // A junction needs no right of its own on Windows; a link to a file does.
    const linked = drop("linked", `in/${name}`);
    fs.symlinkSync(outside, path.join(dirOf(linked), "in"), "junction");
    await refused(linked);
    if (process.platform === "win32") return;
    fs.rmSync(path.join(dirOf(later), name));
    fs.symlinkSync(path.join(outside, name), path.join(dirOf(later), name));
    await refused(later);
  }, 60_000);
});

describe.each(TREES)("%s and a damaged record", (tree) => {
  const files = {
    switches: path.join("config", "capabilities.json"),
    trust: trust.FILE as string,
  };
  const wreck = (file: string, body: string, backupToo: boolean) => {
    fs.writeFileSync(path.join(root, file), body);
    if (backupToo) fs.writeFileSync(path.join(root, `${file}.bak`), body);
    capabilities.invalidate();
  };
  const BAD = ["", '{"schema":2,"items', "null", "[]", '{"items":[]}', '"x"', "\u0000\u0000\u0000"];

  it("a cut-off record is read from its copy", async () => {
    const id = await added(tree);
    // One more save, so the copy holds the item too.
    capabilities.setEnabled(roots, id, true);
    trust.edit(root, () => true);
    for (const file of Object.values(files)) wreck(file, '{"schema":2,"ite', false);
    expect(itemOf(id)).toMatchObject({ enabled: true });
  }, 60_000);

  it("with no copy nothing is trusted, nothing runs, and no switch is written over the damage", async () => {
    const id = await added(tree);
    for (const body of BAD) {
      wreck(files.trust, body, true);
      const item = itemOf(id);
      expect(item, body).toBeTruthy();
      if (tree !== "tools") expect(item.enabled, body).toBe(false);
      expect(lifecycle.mayRun(roots, id, { allowDisabled: true }).ok, body).toBe(false);
    }
    for (const body of ["", '{"schema":2,"x', "[]", "null"]) {
      wreck(files.switches, body, true);
      expect(() => capabilities.list(roots)).not.toThrow();
      expect(capabilities.setEnabled(roots, id, true)).toMatchObject({
        ok: false,
        error: expect.stringMatching(/damaged/),
      });
      expect(fs.readFileSync(path.join(root, files.switches), "utf8")).toBe(body);
    }
  }, 60_000);

  it("rows of the wrong shape and names of the language itself say nothing", async () => {
    const id = await added(tree);
    for (const row of [5, "verified", [], null, { status: "verified" }, { sha256: "x" }]) {
      wreck(
        files.trust,
        `{"schema":1,"items":{${JSON.stringify(id)}:${JSON.stringify(row)},"__proto__":{"status":"verified"}}}`,
        true,
      );
      expect(lifecycle.mayRun(roots, id, { allowDisabled: true }).ok, JSON.stringify(row)).toBe(
        false,
      );
    }
    wreck(files.switches, `{"schema":2,"__proto__":{"${id}":true},"${id}":"true"}`, true);
    expect(() => capabilities.list(roots)).not.toThrow();
    expect(({} as Json)[id]).toBeUndefined();
  }, 60_000);
});

describe.each(TREES)("a huge pack of %s", (tree) => {
  it("is refused or stays off with a plain reason, and the list answers quickly", () => {
    const { segment, write } = kinds.KINDS[tree];
    const drop = (slug: string, files: [string, string | Buffer][]) => {
      const dir = dirOf(`${tree}/${segment}/${slug}`);
      const pack = packOf(tree);
      const { code, ...manifest } = pack as Json;
      const all: [string, string | Buffer][] = [
        [write, JSON.stringify({ ...manifest, id: slug, enabled: true })],
        ...(code ? ([[manifest.entry, code]] as [string, string][]) : []),
        ...files,
      ];
      for (const [name, body] of all) {
        fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
        fs.writeFileSync(path.join(dir, name), body);
      }
      return `${tree}/${segment}/${slug}`;
    };
    const ids = [
      drop(
        "many",
        Array.from({ length: 3000 }, (_, i) => [`lib/f${i}.txt`, "x"]),
      ),
      drop("heavy", [["blob.bin", Buffer.alloc(6 * 1024 * 1024, 7)]]),
      drop("deep", [[`${"d/".repeat(60)}end.txt`, "x"]]),
      drop("long", [["words.txt", `${"a".repeat(900_000)}!`]]),
    ];
    capabilities.invalidate();
    const started = Date.now();
    for (const id of ids) {
      expect(itemOf(id)?.enabled ?? false, id).toBe(false);
      const may = lifecycle.mayRun(roots, id, { allowDisabled: true });
      expect(may.ok, id).toBe(false);
      expect(may.error, id).toMatch(/[a-z ]{10,}/);
    }
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(capabilities.setEnabled(roots, ids[0], true)).toMatchObject({ ok: false });
    // The same through an install: what is too large never lands.
    const files = Array.from({ length: 400 }, (_, i) => ({ path: `lib/${i}.txt`, content: "x" }));
    const done = install(tree, { id: "from-outside", files });
    if (done.ok)
      expect(
        fs.readdirSync(path.join(dirOf(done.id), "lib")).length + done.skippedFiles.length,
      ).toBe(400);
    else expect(done.error).toMatch(/more than|larger|too/);
  }, 60_000);
});

describe.each(TREES)("%s with a name in Hindi", (tree) => {
  it("get an id of their own, keep the name, run, and travel", async () => {
    const id = await added(tree, { id: "", name: "मेरा सहायक", title: "मेरा सहायक" });
    expect(id).toMatch(/^[a-z]+\/[a-z]+\/[a-z0-9-]+$/);
    expect(itemOf(id).name).toBe("मेरा सहायक");
    // The same name is the same item, however the letters are put together; another name is another item.
    expect(
      install(tree, { id: "", name: "मेरा सहायक".normalize("NFD"), version: "1.1.0" }),
    ).toMatchObject({
      ok: false,
      exists: true,
      id,
    });
    const other = install(tree, { id: "", name: "दूसरा काम" });
    expect(other.ok, other.error).toBe(true);
    expect(other.id).not.toBe(id);
    if (tree !== "workflows") expect(await run(id, "नमस्ते")).toMatchObject({ said: "नमस्ते" });
    const copy = lifecycle.duplicatePack(id, "", roots);
    expect(copy.ok, copy.error).toBe(true);
    expect(copy.id).not.toBe(id);
    expect(itemOf(copy.id).name).toContain("मेरा सहायक");
    const out = path.join(base, "बाहर.zip");
    const exported = await lifecycle.exportPack(id, out, roots);
    expect(exported.ok, exported.error).toBe(true);
  }, 60_000);
});

describe.each(TREES)("FRIDAY ends in the middle of an update of %s", (tree) => {
  // A full disk or a power cut: from the step where it happens on, nothing more is written.
  it.each(["renameSync", "writeFileSync"] as const)(
    "at whichever %s it breaks off, the item is whole, and nothing unchecked runs",
    async (call) => {
      const id = await added(tree);
      const real = fs[call] as (...given: unknown[]) => unknown;
      let brokeOff = 0;
      let through = false;
      for (let step = 0; step < 60 && !through; step += 1) {
        let left = step;
        const spy = vi.spyOn(fs, call).mockImplementation(((...given: unknown[]) => {
          if (left <= 0) throw Object.assign(new Error("the power went"), { code: "EIO" });
          left -= 1;
          return real(...given);
        }) as never);
        // It answers with the reason; it does not throw.
        const done = install(tree, {}, { replace: true }, step + 2);
        spy.mockRestore();
        through = left > 0 && done.ok;
        // FRIDAY starts again: nothing of before is in memory, and what she does at the start runs.
        capabilities.invalidate();
        capabilities.resetIndex();
        capabilities.migrateWorkspace(roots);
        expect(itemOf(id), `step ${step}: ${done.error}`).toBeTruthy();
        const pack = lifecycle.loadPack(dirOf(id), tree, id);
        expect(pack.ok, `step ${step}: ${pack.error}`).toBe(true);
        // What may run is what was checked, and only version 1 ever was.
        const { version } = pack.manifest;
        const may = lifecycle.mayRun(roots, id, { allowDisabled: true });
        expect(may.ok, `step ${step}: v${version} ${may.error}`).toBe(version === "1.0.0");
        if (through) break;
        brokeOff += 1;
        if (may.ok) continue;
        const back = install(tree, {}, { replace: true }, 1);
        expect(back.ok, `step ${step}: ${back.error}`).toBe(true);
        expect((await check(id)).tested.ok).toBe(true);
      }
      expect(brokeOff).toBeGreaterThan(1);
      expect(through).toBe(true);
    },
    120_000,
  );
});
