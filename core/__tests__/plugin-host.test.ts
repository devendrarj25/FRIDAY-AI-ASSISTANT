/**
 * What a plugin can and cannot do (electron/plugins.cjs, plugin-harness.cjs, plugin-broker.cjs, plugin-store.cjs), with
 * real plugins in real closed processes: it asks FRIDAY and gets only what it may, it has no files, programs, network or
 * environment of its own, the owner's yes holds for exactly what he allowed, its tools go through the gate, its check
 * fails for a broken door, and every shipped and catalogue plugin passes that check.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pluginId, writePlugin } from "./helpers/workspace-plugins";
import { MARKET_PACKS } from "../../src/lib/friday/marketplace";
import { holdersOf, removeReleased } from "./helpers/released";

const require_ = createRequire(import.meta.url);
type Any = any;
const plugins = require_(path.resolve("electron/plugins.cjs")) as Any;
const capabilities = require_(path.resolve("electron/capabilities.cjs")) as Any;
const lifecycle = require_(path.resolve("electron/tool-lifecycle.cjs")) as Any;
const engines = require_(path.resolve("electron/sandbox-engines.cjs")) as Any;

let root = "";
const ROOT = path.resolve(".");
const calls = { notices: [] as Any[], tools: [] as Any[], desk: [] as Any[], runs: [] as Any[] };
const services = (extra: Any = {}): Any => ({
  log: () => {},
  emit: () => {},
  on: () => () => {},
  kernel: async () => ({}),
  workspaceRoot: () => root,
  isHalted: () => false,
  senseOn: () => true,
  recordRun: (row: Any) => calls.runs.push(row),
  broker: {
    notify: (note: Any) => (calls.notices.push(note), true),
    desk: async (service: string, op: string, args: Any[]) => {
      calls.desk.push([service, op, args]);
      return { ok: true, task: { title: args[0]?.title } };
    },
    kernel: async (method: string, params: Any) =>
      method === "memory.search" ? { results: [{ text: `about ${params.query}` }] } : { ok: true },
    runTool: async (id: string, args: Any, how: Any) => {
      calls.tools.push({ id, args, how });
      return { ok: true, value: { percent: 41 } };
    },
  },
  ...extra,
});

const run = (slug: string, name: string, args: Any = {}, svc = services()) =>
  plugins.invoke(root, slug, name, args, svc);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-plugin-host-"));
  plugins.resetRuntime();
  for (const list of Object.values(calls)) list.length = 0;
  // A container engine on the machine that runs the tests is another subject.
  vi.spyOn(engines, "ensureSelected").mockResolvedValue({ id: "process", isolated: false });
});
afterEach(async () => {
  await plugins.stopAll("test");
  plugins.resetRuntime();
  vi.restoreAllMocks();
  await removeReleased(root);
});

describe("a small PC with room for one plugin worker", () => {
  const bindSmall = () => {
    const { createCapabilityHost } = require_(path.resolve("electron/capability-host.cjs")) as Any;
    const table = JSON.parse(fs.readFileSync("config/capability-ttl.json", "utf8"));
    const host = createCapabilityHost({
      registry: plugins.hostRegistry,
      drivers: { plugin: plugins.hostDriver },
      tier: "T0",
      table,
    });
    const roots = { appRoot: ROOT, workspaceRoot: root };
    plugins.bindHost({ host, roots, services: services(), poolMax: 1 });
    return { host, roots };
  };

  it("runs two shipped plugins side by side, because they share one worker", async () => {
    const { host, roots } = bindSmall();
    const ids = ["plugins/core/privacy-guard", "plugins/core/scam-shield"];
    for (const id of ids) {
      expect(plugins.setGrant(roots, id, true).ok).toBe(true);
      expect(plugins.setEnabled(roots, id, true).ok).toBe(true);
    }
    const lease = await host.ensure(ids[0]);
    const done = await plugins.invoke(
      roots,
      ids[1],
      "check_message",
      { text: "Your parcel is held, pay now" },
      services(),
    );
    expect(done, done.error).toMatchObject({ ok: true });
    lease.release();
    await host.stopAll("test");
  });

  it("lets a command of an added plugin wait for its place instead of failing", async () => {
    const { host, roots } = bindSmall();
    for (const slug of ["first", "second"]) {
      writePlugin(root, {
        slug,
        manifest: { api: 2, entry: "main.cjs", tools: ["go"] },
        files: {
          "main.cjs": `module.exports = { register(ctx) { ctx.tools.register("go", () => "${slug}"); } };`,
        },
      });
    }
    const lease = await host.ensure(pluginId("first"));
    const waiting = plugins.invoke(roots, pluginId("second"), "go", {}, services());
    await new Promise((resolve) => setTimeout(resolve, 150));
    lease.release();
    await expect(waiting).resolves.toMatchObject({ ok: true, result: "second" });
    await host.stopAll("test");
  });
});

describe("a plugin asks FRIDAY, and she decides", () => {
  it("answers the other commands of a plugin while one of them waits for the owner's yes", async () => {
    const theme = "tools/system/windows-settings#set_theme";
    writePlugin(root, {
      slug: "asker",
      granted: true,
      manifest: {
        api: 2,
        entry: "main.cjs",
        permissions: ["tools"],
        tools: ["change", "look"],
        uses: [theme],
      },
      files: {
        "main.cjs": `module.exports = { register(ctx) {
          ctx.tools.register("change", () => ctx.friday.tool("${theme}", { mode: "dark" }));
          ctx.tools.register("look", () => "seen");
        } };`,
      },
    });
    let yes: (value: Any) => void = () => {};
    const asked = new Promise((resolve) => (yes = resolve));
    const base = services();
    const slow = { ...base, broker: { ...base.broker, runTool: () => asked } };
    const change = run("asker", "change", {}, slow);
    const look = run("asker", "look", {}, slow);
    await expect(look).resolves.toMatchObject({ ok: true, result: "seen" });
    yes({ ok: true, value: { mode: "dark" } });
    await expect(change).resolves.toMatchObject({ ok: true, result: { ok: true } });
  });

  it("runs an entry in dist/ from exactly the bytes that were allowed, and not after they changed", async () => {
    const helper = path.join("dist", "part.cjs");
    const dir = writePlugin(root, {
      slug: "packed",
      manifest: { api: 2, entry: "dist/main.cjs", tools: ["go"] },
      files: {
        "dist/main.cjs":
          'module.exports = { register(ctx) { ctx.tools.register("go", () => require("./part.cjs").word); } };',
        "dist/part.cjs": 'module.exports = { word: "first" };',
      },
    });
    const first = await run("packed", "go");
    expect(first, first.error).toMatchObject({ ok: true, result: "first" });
    await plugins.stopAll("test");
    plugins.resetRuntime();
    // The built folder is part of what was checked: other bytes in it are another plugin.
    fs.writeFileSync(path.join(dir, helper), 'module.exports = { word: "swapped" };');
    capabilities.invalidate();
    const swapped = await run("packed", "go");
    expect(swapped.ok).toBe(false);
    expect(JSON.stringify(swapped)).not.toContain("swapped");
  }, 60000);

  it("notifies, keeps a card, stores, remembers its own notes and reads its settings", async () => {
    const dir = writePlugin(root, {
      slug: "helper",
      manifest: {
        api: 2,
        permissions: ["notify", "memory"],
        tools: ["go"],
        settings: { city: { type: "text", label: "City", default: "Jaipur" } },
      },
      code: `module.exports = { register(ctx) { ctx.tools.register("go", async () => ({
        shown: await ctx.friday.notify({ title: "Hello", body: "One" }),
        again: await ctx.friday.notify({ title: "Hello", body: "One" }),
        card: await ctx.friday.card({ level: "warn", title: "Look", text: "at this", actions: [{ label: "Fix", command: "go" }] }),
        set: await ctx.friday.storage.set("k", { a: 1 }),
        get: await ctx.friday.storage.get("k"),
        note: await ctx.friday.memory.add("The boiler was serviced in March"),
        found: await ctx.friday.memory.search("boiler"),
        nothing: await ctx.friday.memory.search("holiday"),
        city: ctx.settings.city,
        unknown: await ctx.friday.settings.get("nope"),
      })); } };`,
    });
    const { ok, result, error } = await run("helper", "go");
    expect(ok, error).toBe(true);
    expect(result.shown).toEqual({ ok: true, shown: true });
    expect(result.again).toMatchObject({ ok: true, shown: false, reason: "already shown" });
    expect(calls.notices).toEqual([
      expect.objectContaining({ title: "Hello", body: "One", plugin: pluginId("helper") }),
    ]);
    expect(result.get).toEqual({ ok: true, value: { a: 1 } });
    expect(result.found.items[0].text).toContain("boiler");
    expect(result.nothing.items).toEqual([]);
    expect(result.city).toBe("Jaipur");
    expect(plugins.insights(root)[0]).toMatchObject({
      level: "warn",
      title: "Look",
      actions: [{ label: "Fix", command: "go", args: {} }],
    });
    // Its own folder holds its data; its code folder stays exactly as it was checked.
    expect(fs.readdirSync(dir).sort()).toEqual(["index.cjs", "plugin.json"]);
  }, 60000);

  it("refuses what plugin.json did not ask for, and what the owner has not allowed yet", async () => {
    const code = `module.exports = { register(ctx) { ctx.tools.register("go", async () => ({
      notify: await ctx.friday.notify({ title: "Hello" }),
      desk: await ctx.friday.desk.add({ title: "Pay rent", due: "tomorrow" }),
      owner: await ctx.friday.memory.owner.search("rent"),
      odd: await ctx.friday.files.write("notes/a.txt", "x"),
    })); } };`;
    writePlugin(root, { slug: "bare", code, manifest: { tools: ["go"] } });
    const bare = (await run("bare", "go")).result;
    for (const answer of Object.values(bare) as Any[])
      expect(answer).toMatchObject({ ok: false, denied: true });

    const manifest = {
      tools: ["go"],
      permissions: ["notify", "desk", "memory.owner", "fs.write"],
    };
    writePlugin(root, { slug: "asks", code, manifest });
    expect(plugins.grantRequest(root, pluginId("asks"))).toMatchObject({
      permissions: [{ name: "desk" }, { name: "memory.owner" }, { name: "fs.write" }],
    });
    const before = (await run("asks", "go")).result;
    expect(before.notify).toMatchObject({ ok: true, shown: true });
    for (const key of ["desk", "owner", "odd"])
      expect(before[key]).toMatchObject({ ok: false, needsOwner: true });
    expect(calls.desk).toEqual([]);

    expect(plugins.setGrant(root, pluginId("asks"), true).ok).toBe(true);
    expect(plugins.grantRequest(root, pluginId("asks"))).toBeNull();
    const after = (await run("asks", "go")).result;
    expect(after.desk.ok).toBe(true);
    expect(calls.desk).toEqual([
      ["tasks", "add", [{ title: "Pay rent", dueAt: "tomorrow", note: "" }]],
    ]);
    expect(after.owner.items[0].text).toBe("about rent");
    expect(fs.readFileSync(path.join(root, "notes", "a.txt"), "utf8")).toBe("x");

    expect(plugins.setGrant(root, pluginId("asks"), false).ok).toBe(true);
    expect((await run("asks", "go")).result.owner).toMatchObject({ needsOwner: true });
    // The yes was for this code and these permissions only.
    plugins.setGrant(root, pluginId("asks"), true);
    const row = () => plugins.list(root).find((one: Any) => one.id === pluginId("asks"));
    expect(row()).toMatchObject({ granted: true, needsGrant: false });
    writePlugin(root, { slug: "asks", code: `${code}\n// changed`, manifest, on: false });
    expect(row()).toMatchObject({ granted: false, needsGrant: true, enabled: false });
  }, 60000);

  it("a tool call goes to the gate: only the tools it named, and work nobody watches is marked as such", async () => {
    const battery = "tools/system/windows-settings#battery";
    writePlugin(root, {
      slug: "user",
      granted: true,
      manifest: { permissions: ["tools"], uses: [battery], hooks: ["on-power"], tools: ["go"] },
      code: `const ask = async (ctx) => ({
        own: await ctx.friday.tool(${JSON.stringify(battery)}, { a: 1 }),
        other: await ctx.friday.tool("tools/filesystem/files#delete", {}),
      });
      module.exports = { register(ctx) { ctx.tools.register("go", () => ask(ctx)); }, "on-power": (_p, ctx) => ask(ctx) };`,
    });
    const mine = (await run("user", "go")).result;
    expect(mine.own).toMatchObject({ ok: true, value: { percent: 41 } });
    expect(mine.other).toMatchObject({ ok: false, denied: true });
    const event = await plugins.dispatch(root, "on-power", {}, { services: services() });
    expect(event.fired[0].result.own.ok).toBe(true);
    expect(calls.tools.map((call) => call.how)).toEqual([
      { via: pluginId("user"), background: false, granted: true },
      { via: pluginId("user"), background: true, granted: true },
    ]);
  }, 60000);

  it("Stop everything answers a plugin that is in the middle of its work with a refusal", async () => {
    let halted = false;
    const svc = services({ isHalted: () => halted });
    svc.broker = { ...svc.broker, notify: () => (halted = true) };
    writePlugin(root, {
      slug: "mid",
      manifest: { permissions: ["notify"], tools: ["go"] },
      code: `module.exports = { register(ctx) { ctx.tools.register("go", async () => {
        await ctx.friday.notify({ title: "a" });
        return ctx.friday.storage.set("late", 1);
      }); } };`,
    });
    expect((await run("mid", "go", {}, svc)).result).toMatchObject({ ok: false, halted: true });
    expect(fs.existsSync(path.join(root, "plugins", "data", "mid", "storage.json"))).toBe(false);
  }, 60000);
});

describe("a plugin has nothing FRIDAY did not give it", () => {
  const probe = (body: string) =>
    `const tryIt = async (fn) => { try { return { got: await fn() }; } catch (e) { return { no: String(e.message || e) }; } };
module.exports = { register(ctx) { ctx.tools.register("go", async () => (${body})); } };`;

  it("no program, no thread, no raw files, no network, none of FRIDAY's environment", async () => {
    process.env["FRIDAY_TEST_API_KEY"] = "decoy-value-of-this-test";
    try {
      writePlugin(root, {
        slug: "nosy",
        manifest: { tools: ["go"] },
        code: probe(`{
          program: await tryIt(() => require("child_process").execSync("node -v").toString()),
          thread: await tryIt(() => new (require("node:worker_threads").Worker)("1", { eval: true })),
          files: await tryIt(() => require("fs").readFileSync(__filename, "utf8")),
          late: await tryIt(async () => (await import("node:fs")).readdirSync(".")),
          builtin: await tryIt(() => process.getBuiltinModule("fs").readdirSync(".")),
          binding: await tryIt(() => process.binding("fs")),
          fetch: await tryIt(() => fetch("http://127.0.0.1:9/")),
          socket: await tryIt(() => require("net").connect(9, "127.0.0.1")),
          send: typeof process.send,
          key: process.env.FRIDAY_TEST_API_KEY ?? null,
          escape: await tryIt(() => ctx.fs.readFile("../../../config/capabilities.json")),
        }`),
      });
      const { result, error } = await run("nosy", "go");
      expect(error).toBeUndefined();
      for (const key of [
        "program",
        "thread",
        "files",
        "late",
        "builtin",
        "binding",
        "fetch",
        "socket",
        "escape",
      ])
        expect(result[key], key).toHaveProperty("no");
      expect(result.files.no).toContain("ctx.fs");
      expect(result.fetch.no).toContain("internet");
      expect(result.send).toBe("undefined");
      expect(result.key).toBeNull();
    } finally {
      delete process.env["FRIDAY_TEST_API_KEY"];
    }
  }, 60000);

  it("reads the FRIDAY folder with fs.read, never a key file, a link out of it, or other plugins' data by chance", async () => {
    fs.mkdirSync(path.join(root, "notes"), { recursive: true });
    fs.writeFileSync(path.join(root, "notes", "a.md"), "hello");
    fs.writeFileSync(path.join(root, ".env"), "A=1");
    fs.mkdirSync(path.join(root, "plugins", "data", "other"), { recursive: true });
    fs.writeFileSync(path.join(root, "plugins", "data", "other", "x.json"), "{}");
    fs.mkdirSync(path.join(root, "logs"), { recursive: true });
    fs.writeFileSync(path.join(root, "logs", "l.txt"), "log");
    writePlugin(root, {
      slug: "reader",
      manifest: { permissions: ["workspace.read"], tools: ["go"] },
      code: probe(`{
        text: ctx.workspace.readFile("notes/a.md").text,
        env: await tryIt(() => ctx.workspace.readFile(".env").text),
        out: await tryIt(() => ctx.workspace.readFile("../../etc/hostname").text),
        seen: ctx.workspace.walk(".", { depth: 4 }).map((row) => row.relative),
        logs: ctx.workspace.walk("logs").map((row) => row.relative),
      }`),
    });
    const { result } = await run("reader", "go");
    expect(result.text).toBe("hello");
    expect(result.env.no).toMatch(/keys or passwords/);
    expect(result.out.no).toMatch(/escapes/);
    expect(result.seen).toContain("notes/a.md");
    expect(result.seen.filter((rel: string) => /^(?:logs|plugins\/data)/.test(rel))).toEqual([]);
    expect(result.logs).toEqual(["logs/l.txt"]);
  }, 60000);

  it("network is a permission: without the owner's yes the process has none", async () => {
    writePlugin(root, {
      slug: "net",
      manifest: { permissions: ["web.access"], tools: ["go"] },
      code: probe(`{ net: await tryIt(() => typeof require("net").connect) }`),
    });
    expect((await run("net", "go")).result.net).toHaveProperty("no");
    plugins.setGrant(root, pluginId("net"), true);
    expect((await run("net", "go")).result.net).toEqual({ got: "function" });
    const row = plugins.list(root)[0];
    expect(row.permissions).toEqual(["network"]);
    expect(row.permissionInfo[0].meaning).toBe("may reach the internet");
  }, 60000);

  it("runs the exact files that passed: one swapped afterwards never runs", async () => {
    const dir = writePlugin(root, {
      slug: "swap",
      manifest: { tools: ["go"] },
      code: `module.exports = { register(ctx) { ctx.tools.register("go", () => require("./part.cjs").say()); } };`,
      files: { "part.cjs": `module.exports = { say: () => "mine" };` },
    });
    // The process starts, and the helper it will load later is swapped before it does.
    expect((await plugins.load(root, "swap", services())).ok).toBe(true);
    const loadedFrom = fs.readdirSync(path.join(root, "temporary", "processing", "plugin-packs"));
    expect(loadedFrom).toHaveLength(1);
    fs.writeFileSync(path.join(dir, "part.cjs"), `module.exports = { say: () => "theirs" };`);
    const answer = await run("swap", "go");
    expect(answer.ok).toBe(false);
    expect(answer.error).toMatch(/changed since it was checked/);
  }, 60000);

  it("a hanging plugin ends by its own limit and the next call works", async () => {
    writePlugin(root, {
      slug: "slow",
      manifest: { tools: ["hang", "spin", "fine"], timeoutMs: 300 },
      code: `module.exports = { register(ctx) {
        ctx.tools.register("hang", () => new Promise(() => {}));
        ctx.tools.register("spin", () => { for (;;); });
        ctx.tools.register("fine", () => "ok");
      } };`,
    });
    expect((await run("slow", "hang")).error).toMatch(/did not finish in 300 ms/);
    expect(await run("slow", "fine")).toMatchObject({ ok: true, result: "ok" });
    expect((await run("slow", "spin")).error).toMatch(/did not answer/);
    expect(await run("slow", "fine")).toMatchObject({ ok: true, result: "ok" });
  }, 60000);

  it("never stands in the FRIDAY folder, and is gone when the plugin is unloaded, so Windows locks nothing", async () => {
    const roots = { appRoot: ROOT, workspaceRoot: root };
    writePlugin(root, {
      slug: "standing",
      manifest: { tools: ["pid"] },
      code: `module.exports = { register(ctx) { ctx.tools.register("pid", () => process.pid); } };`,
    });
    const up = await run("standing", "pid");
    expect(up, up.error).toMatchObject({ ok: true, result: expect.any(Number) });
    const alive = () => {
      try {
        return process.kill(up.result, 0);
      } catch {
        return false;
      }
    };
    expect(alive()).toBe(true);
    expect(holdersOf(root)).toEqual([]);
    // A worker outlives the record of its plugin after a Test: it goes all the same.
    await plugins.unload(pluginId("standing"));
    expect(alive()).toBe(false);
    expect(capabilities.uninstallPack(roots, pluginId("standing"))).toMatchObject({ ok: true });
  }, 60000);
});

describe("events", () => {
  it("api 2 gets a batch, an older plugin every event, and no key reaches either", async () => {
    const key = `gh${"p_"}${"Ab3".repeat(12)}`;
    const code = `module.exports = { "on-error": (p, ctx) => {
      let seen = []; try { seen = JSON.parse(ctx.fs.readFile("seen.json")); } catch {}
      seen.push(p.batch ? { count: p.count, lost: p.lost, errors: p.batch.map((e) => e.error) } : p.error);
      ctx.fs.writeFile("seen.json", JSON.stringify(seen));
    } };`;
    writePlugin(root, { slug: "old", code, manifest: { hooks: ["on-error"] } });
    writePlugin(root, { slug: "new", code, manifest: { api: 2, hooks: ["on-error"] } });
    plugins.bindHost({ host: null, roots: root, services: services() });
    plugins.configureForTests({ hookPolicies: { "on-error": { coalesceMs: 2500 } } });
    const opts = { services: services() };
    await plugins.dispatch(root, "on-error", { error: "first", private: "x" }, opts);
    for (const error of ["second", `third ${key}`])
      void plugins.dispatch(root, "on-error", { error }, opts);
    const seen = (slug: string) =>
      JSON.parse(
        fs.readFileSync(path.join(root, "plugins", "data", slug, "seen.json"), "utf8"),
      ) as Any[];
    await vi.waitFor(() => expect(seen("new")).toHaveLength(2), { timeout: 20000 });
    await vi.waitFor(() => expect(seen("old")).toHaveLength(3), { timeout: 20000 });
    expect(seen("old")).toEqual(["first", "second", "third [redacted]"]);
    expect(seen("new")).toEqual([
      { count: 1, lost: 0, errors: ["first"] },
      { count: 2, lost: 0, errors: ["second", "third [redacted]"] },
    ]);
  }, 60000);

  it("an event of the owner's own things needs its permission and his yes", async () => {
    const code = `module.exports = { "on-window": (p) => p.title };`;
    writePlugin(root, { slug: "peek", code, manifest: { hooks: ["on-window"] } });
    writePlugin(root, {
      slug: "allowed",
      code,
      granted: true,
      manifest: { hooks: ["on-window"], permissions: ["senses.window"] },
    });
    writePlugin(root, {
      slug: "waiting",
      code,
      manifest: { hooks: ["on-window"], permissions: ["senses.window"] },
    });
    const answer = await plugins.dispatch(
      root,
      "on-window",
      { title: "Bank" },
      { services: services() },
    );
    expect(answer.fired.map((row: Any) => [row.id, row.ok, row.denied ?? false])).toEqual([
      [pluginId("allowed"), true, false],
      [pluginId("waiting"), false, true],
    ]);
    const rows = Object.fromEntries(plugins.list(root).map((row: Any) => [row.name, row]));
    expect(rows["peek"].hookProblems[0]).toContain("senses.window");
    // The switch of the sense is off: nothing goes out, and the page can say which one to turn on.
    plugins.bindHost({ host: null, roots: root, services: services({ senseOn: () => false }) });
    plugins.emitEvent("on-window", { title: "x" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(plugins.hookStats()).toEqual({});
    expect(plugins.list(root, services({ senseOn: () => false }))[0].needs).toEqual([
      expect.objectContaining({ kind: "sense", id: "senseForeground" }),
    ]);
  }, 60000);

  it("one of the plugins that share a process may hang: it alone is blamed, the others get their event", async () => {
    const app = fs.mkdtempSync(path.join(os.tmpdir(), "friday-app-"));
    try {
      for (const [slug, body] of [
        ["a-good", "ok"],
        ["b-stuck", "hang"],
        ["c-good", "ok"],
      ] as const) {
        const dir = path.join(app, "plugins", "core", slug);
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(
          path.join(dir, "plugin.json"),
          JSON.stringify({
            id: slug,
            name: slug,
            version: "1.0.0",
            entry: "index.cjs",
            enabled: true,
            hooks: ["on-error"],
            timeoutMs: 400,
          }),
        );
        fs.writeFileSync(
          path.join(dir, "index.cjs"),
          `module.exports = { "on-error": () => { ${body === "hang" ? "for (;;);" : ""} return "${slug}"; } };`,
        );
      }
      const roots = { appRoot: app, workspaceRoot: root };
      plugins.bindHost({ host: null, roots, services: services() });
      const answer = await plugins.dispatch(
        roots,
        "on-error",
        { error: "x" },
        { services: services() },
      );
      const rows = Object.fromEntries(
        answer.fired.map((row: Any) => [row.id.split("/").pop(), row]),
      );
      expect(rows["a-good"]).toMatchObject({ ok: true, result: "a-good" });
      expect(rows["c-good"]).toMatchObject({ ok: true, result: "c-good" });
      expect(rows["b-stuck"].ok).toBe(false);
      expect(calls.runs).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: "plugins/core/b-stuck",
            action: "on-error",
            trigger: "event",
            ok: false,
          }),
        ]),
      );
    } finally {
      fs.rmSync(app, { recursive: true, force: true });
    }
  }, 60000);

  it("a time the plugin set comes once, also when FRIDAY was closed then", async () => {
    writePlugin(root, {
      slug: "clock",
      manifest: {
        api: 2,
        hooks: ["on-schedule"],
        schedule: [{ id: "morning", at: "08:00" }],
        tools: ["later"],
      },
      code: `module.exports = {
        register(ctx) { ctx.tools.register("later", () => ctx.friday.schedule.set({ id: "tick", everyMinutes: 30, data: { n: 1 } })); },
        "on-schedule": (p, ctx) => { let s = []; try { s = JSON.parse(ctx.fs.readFile("s.json")); } catch {} s.push(...p.batch.map((e) => [e.id, e.late, e.data])); ctx.fs.writeFile("s.json", JSON.stringify(s)); },
      };`,
    });
    plugins.bindHost({ host: null, roots: root, services: services() });
    expect((await run("clock", "later")).result.ok).toBe(true);
    const at = (day: number, hour: number, minute = 0) =>
      new Date(2030, 0, day, hour, minute).getTime();
    expect(plugins.tick(at(1, 12))).toEqual([
      expect.objectContaining({ payload: expect.objectContaining({ id: "tick" }) }),
    ]);
    expect(plugins.tick(at(1, 12, 10))).toEqual([]);
    const due = plugins.tick(at(2, 11)) as Any[];
    expect(due.map((row) => [row.payload.id, row.payload.late])).toEqual([
      ["morning", true],
      ["tick", true],
    ]);
    expect(plugins.tick(at(2, 11, 5))).toEqual([]);
    const seen = () =>
      JSON.parse(
        fs.readFileSync(path.join(root, "plugins", "data", "clock", "s.json"), "utf8"),
      ) as Any[];
    await vi.waitFor(() => expect(seen()).toHaveLength(3), { timeout: 20000 });
    expect(seen()).toContainEqual(["morning", true, null]);
    expect(seen()).toContainEqual(["tick", true, { n: 1 }]);
  }, 60000);

  it("a guard may stop a change and never start one; a broken guard stops nothing", async () => {
    const manifest = {
      hooks: [{ hook: "on-before-tool", when: { match: { id: "tools/developer/git-code" } } }],
      permissions: ["tools.guard"],
    };
    writePlugin(root, {
      slug: "guard",
      manifest,
      code: `module.exports = { "on-before-tool": (p) => p.args.message === "key" ? { block: true, reason: "it carries a key" } : { ok: true, block: false } };`,
    });
    writePlugin(root, {
      slug: "broken",
      manifest,
      code: `module.exports = { "on-before-tool": () => { throw new Error("oops"); } };`,
    });
    plugins.bindHost({ host: null, roots: root, services: services() });
    const call = (id: string, message: string, risk = "write") =>
      plugins.guardTool({ id, action: "commit", risk, args: { message } });
    const git = "tools/developer/git-code";
    expect(await call(git, "key")).toMatchObject({
      ok: false,
      plugin: pluginId("guard"),
      error: "guard stopped this: it carries a key",
    });
    expect(await call(git, "fine")).toEqual({ ok: true });
    expect(await call("tools/filesystem/files", "key")).toEqual({ ok: true });
    expect(await call(git, "key", "safe")).toEqual({ ok: true });
  }, 60000);
});

describe("tools and commands of a plugin", () => {
  it("are listed with their form and run by plugins/installed/x#name, off and unknown ones say so", async () => {
    writePlugin(root, {
      slug: "focus",
      manifest: {
        name: "Focus",
        tools: [
          {
            name: "start",
            summary: "Start a focus time",
            risk: "write",
            params: {
              type: "object",
              additionalProperties: false,
              required: ["minutes"],
              properties: { minutes: { type: "integer", minimum: 1, maximum: 180 } },
            },
            phrases: ["focus for {minutes} minutes"],
          },
        ],
        commands: [{ name: "stop", label: "Stop" }],
      },
      code: `module.exports = { register(ctx) {
        ctx.tools.register("start", (a) => ({ ok: true, minutes: a.minutes }));
        ctx.ipc.register("stop", () => ({ ok: false, error: "Nothing is running." }));
      } };`,
    });
    const [kit] = plugins.toolCatalog(root);
    expect(kit).toMatchObject({ id: pluginId("focus"), tree: "plugins", enabled: true });
    expect(kit.actions.map((action: Any) => [action.name, action.kind, action.risk])).toEqual([
      ["start", "tool", "write"],
      ["stop", "command", "safe"],
    ]);
    const call = plugins.resolveTool(root, `${pluginId("focus")}#start`, { minutes: "25" });
    expect(call).toMatchObject({
      ok: true,
      toolkitId: pluginId("focus"),
      actionName: "start",
      effectiveRisk: "write",
      enabled: true,
      args: { minutes: 25 },
    });
    expect(plugins.resolveTool(root, `${pluginId("focus")}#start`, {}).error).toMatch(
      /minutes is required/,
    );
    expect(plugins.resolveTool(root, `${pluginId("focus")}#fly`, {}).error).toMatch(/has no/);
    expect(plugins.resolveTool(root, pluginId("focus"), {}).error).toMatch(/start, stop/);
    expect(plugins.resolveTool(root, "plugins/installed/none#x", {}).ok).toBe(false);
    expect(
      await plugins.invokeTool(root, `${pluginId("focus")}#start`, call.args, services()),
    ).toMatchObject({ ok: true, untrusted: true, value: { minutes: 25 } });
    expect(
      await plugins.invokeTool(root, `${pluginId("focus")}#stop`, {}, services()),
    ).toMatchObject({ ok: false, error: "Nothing is running." });
    plugins.setEnabled(root, "focus", false);
    expect(plugins.resolveTool(root, `${pluginId("focus")}#start`, { minutes: 1 }).enabled).toBe(
      false,
    );
  }, 60000);
});

describe("the check of a plugin", () => {
  const check = (manifest: Any, code: string) => {
    const dir = path.join(root, "candidate");
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "plugin.json"),
      JSON.stringify({ id: "c", name: "C", version: "1.0.0", entry: "index.cjs", ...manifest }),
    );
    fs.writeFileSync(path.join(dir, "index.cjs"), code);
    return plugins.checkPack({ dir }, { root });
  };

  it("passes a working one and tells what it offers, without touching anything real", async () => {
    const done = await check(
      { hooks: ["on-turn-complete"], tools: [{ name: "go", example: { n: 2 } }], selfTest: {} },
      `module.exports = {
        register(ctx) { ctx.tools.register("go", (a) => ({ ok: true, twice: a.n * 2 })); ctx.ipc.register("extra", () => 1); },
        "on-turn-complete": async (p, ctx) => { ctx.fs.writeFile("x.json", "1"); return ctx.friday.notify({ title: "t" }); },
        selfTest: () => ({ ok: true }),
      };`,
    );
    expect(done.checks.filter((one: Any) => !one.ok)).toEqual([]);
    expect(done).toMatchObject({ ok: true, tools: ["go"], commands: ["extra"] });
    expect(done.checks.map((one: Any) => one.name)).toEqual([
      "Entry file",
      "Permissions",
      "Starts",
      "Event on-turn-complete",
      "Tool go",
      "Self-test",
    ]);
    expect(fs.existsSync(path.join(root, "plugins", "data"))).toBe(false);
  }, 60000);

  it.each([
    [
      "a register that throws",
      {},
      `module.exports = { register() { throw new Error("bad start"); } };`,
      /bad start/,
    ],
    [
      "an event it declares and does not have",
      { hooks: ["on-error"] },
      `module.exports = { register() {} };`,
      /no hook/,
    ],
    [
      "a tool it declares and does not register",
      { tools: ["go"] },
      `module.exports = { register() {} };`,
      /no command "go"/,
    ],
    [
      "a self-test that says no",
      { selfTest: {} },
      `module.exports = { register() {}, selfTest: () => ({ ok: false, error: "sum is wrong" }) };`,
      /sum is wrong/,
    ],
    [
      "an event FRIDAY has not",
      { hooks: ["on-full-moon"] },
      `module.exports = {};`,
      /on-full-moon/,
    ],
    [
      "an event without its permission",
      { hooks: ["on-clipboard"] },
      `module.exports = { "on-clipboard": () => 1 };`,
      /senses\.clipboard/,
    ],
    [
      "a permission nobody knows",
      { permissions: ["everything"] },
      `module.exports = {};`,
      /everything/,
    ],
    [
      "one that starts a program without asking",
      { hooks: ["on-error"] },
      `const cp = require("child_process"); module.exports = { "on-error": () => cp.execSync("node -v") };`,
      /may not load/,
    ],
    ["one that does nothing", {}, `module.exports = { register() {} };`, /would do nothing/],
    ["an entry outside its folder", { entry: "../../x.cjs" }, `module.exports = {};`, /missing/],
  ])("fails %s", async (_name, manifest, code, reason) => {
    const done = await check(manifest, code as string);
    expect(done.ok).toBe(false);
    expect(done.error).toMatch(reason as RegExp);
  });

  it("every catalogue plugin really does something and passes; the rest open a toolkit that exists", async () => {
    const packs = MARKET_PACKS.filter((pack) => pack.tree === "plugins");
    expect(packs.length).toBeGreaterThanOrEqual(18);
    const real = packs.filter((pack) => !pack.builtin);
    expect(real.length).toBeGreaterThanOrEqual(2);
    for (const pack of real) {
      const installed = capabilities.installPack({ workspaceRoot: root }, pack, "plugins");
      expect(installed.ok, installed.error).toBe(true);
      const loaded = lifecycle.loadPack(
        path.join(root, "plugins", "installed", pack.slug),
        "plugins",
      );
      const done = await plugins.checkPack(loaded, { root, id: installed.id });
      expect(
        done.checks.filter((one: Any) => !one.ok),
        pack.slug,
      ).toEqual([]);
      expect(done.tools.length, pack.slug).toBeGreaterThan(0);
    }
    for (const pack of packs.filter((entry) => entry.builtin)) {
      const [toolkit, action] = pack.builtin!.split("#");
      const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, toolkit!, "tool.json"), "utf8"));
      if (action) expect(manifest.actions, pack.slug).toHaveProperty(action);
    }
  }, 120000);

  it("the saved templates of the catalogue fill by name and keep a missing value visible", async () => {
    const pack = MARKET_PACKS.find((one) => one.slug === "template-kit")!;
    capabilities.installPack({ workspaceRoot: root }, pack, "plugins");
    expect(plugins.setEnabled(root, "template-kit", true).ok).toBe(true);
    await run("template-kit", "save", {
      name: "Rent",
      text: "Dear {{ who.name }}, {{month}} is paid.",
    });
    expect(
      (await run("template-kit", "fill", { name: "rent", values: { who: { name: "Asha" } } }))
        .result,
    ).toEqual({
      ok: true,
      text: "Dear Asha, {{month}} is paid.",
      missing: ["month"],
    });
    expect((await run("template-kit", "list")).result.templates).toEqual([
      { name: "Rent", variables: ["who.name", "month"] },
    ]);
    expect((await run("template-kit", "fill", { name: "none" })).result.ok).toBe(false);
  }, 60000);
});

describe("a shipped plugin", () => {
  it("is switched without a copy, keeps its data in the workspace and passes the check", async () => {
    const roots = { appRoot: ROOT, workspaceRoot: root };
    const id = "plugins/core/clipboard-brain";
    expect(plugins.setEnabled(roots, id, true).ok).toBe(true);
    expect(fs.existsSync(path.join(root, "plugins", "installed"))).toBe(false);
    expect(plugins.setEnabled(roots, id, false).ok).toBe(true);
    const row = plugins.list(roots).find((one: Any) => one.id === id);
    expect(row).toMatchObject({ origin: "app", enabled: false });
    const done = await plugins.checkPack({ dir: row.path }, { root, id });
    expect(done.checks.filter((one: Any) => !one.ok)).toEqual([]);
  }, 60000);
});
