/**
 * The rules around plugins that need no process: the one permission table and the one event table, what leaves the main
 * process of an event, the limits of the broker, when a time comes, how a call is told from a program in the tray, what
 * the sense feed tells, and that main wires all of it through the one gate.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pluginWarnings } from "../../src/lib/friday/brain/plugin-warnings";
import { fenceToolOutput } from "../../src/lib/friday/brain/tool-router";

const require_ = createRequire(import.meta.url);
type Any = any;
const permissions = require_(path.resolve("electron/plugin-permissions.cjs")) as Any;
const events = require_(path.resolve("electron/plugin-events.cjs")) as Any;
const store = require_(path.resolve("electron/plugin-store.cjs")) as Any;
const { createPluginBroker, cleanCard, LIMITS } = require_(
  path.resolve("electron/plugin-broker.cjs"),
) as Any;
const meeting = require_(path.resolve("electron/meeting-watch.cjs")) as Any;
const { createSenseFeed } = require_(path.resolve("electron/sense-feed.cjs")) as Any;

const temps: string[] = [];
const temp = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-plugin-rules-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  vi.useRealTimers();
  for (const dir of temps.splice(0))
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe("one permission table", () => {
  it("reads old words as today's, and a word nobody knows as the strictest", () => {
    expect(permissions.canonicalList(["web.access", "network", "host.require", "fs.read"])).toEqual(
      ["network", "host", "fs.read"],
    );
    expect(permissions.riskOf([])).toBe("safe");
    expect(permissions.riskOf(["fs.read", "notify"])).toBe("safe");
    expect(permissions.riskOf(["web.access"])).toBe("write");
    expect(permissions.riskOf(["host.require"])).toBe("exec");
    expect(permissions.riskOf(["make.coffee"])).toBe("exec");
    expect(permissions.wantsYes(["fs.read", "notify", "memory"])).toBe(false);
    expect(permissions.wantsYes(["senses.clipboard"])).toBe(true);
  });

  it("every permission has words, a tier and aliases of its own, and every event names a real one", () => {
    const seen = new Set<string>();
    for (const [name, row] of Object.entries(permissions.PERMISSIONS) as [string, Any][]) {
      expect(["safe", "write", "exec"]).toContain(row.risk);
      expect(row.meaning, name).toMatch(/^(?:may|sees) /);
      for (const alias of [name, ...row.aliases]) {
        expect(seen.has(alias), alias).toBe(false);
        seen.add(alias);
      }
    }
    for (const event of events.describeEvents()) {
      expect(event.summary.length, event.hook).toBeGreaterThan(5);
      expect(Object.keys(event.fields).length, event.hook).toBeGreaterThan(0);
      if (event.permission) expect(permissions.known(event.permission)).toBe(true);
      const sample = events.cleanPayload(event.hook, events.samplePayload(event.hook));
      expect(Object.keys(sample).length, event.hook).toBeGreaterThan(0);
    }
  });
});

describe("what leaves the main process of an event", () => {
  it("only the documented fields, bounded, and no secret in any shape", () => {
    const github = `gh${"p_"}${"Ab3".repeat(12)}`;
    const jwt = `${"ey"}J${"a".repeat(12)}.${"b".repeat(14)}.${"c".repeat(10)}`;
    const clean = events.cleanPayload("on-error", {
      error: `token=${"s".repeat(9)} ${github} ${jwt} https://me:hunter@host.example/x`,
      stack: "not documented",
      ms: Number.NaN,
    });
    expect(Object.keys(clean).sort()).toEqual(["error", "ms", "secret"]);
    expect(clean.ms).toBeNull();
    for (const secret of [github, jwt, "hunter", "sssssssss"])
      expect(clean.error).not.toContain(secret);
    expect(clean.error).toContain("host.example/x");
    expect(events.cleanPayload("on-error", { error: "plain" })).toEqual({ error: "plain" });

    const card = ["4111", "1111", "1111", "1111"].join(" ");
    expect(events.redact(`card ${card} at 1700000000000`)).toBe(
      "card [number ending 11] at 1700000000000",
    );
    const args = events.cleanPayload("on-before-tool", {
      args: { path: "a.txt", password: "x1", deep: { a: { b: { c: { d: 1 } } } } },
    }).args;
    expect(args.password).toBe("[redacted]");
    expect(args.path).toBe("a.txt");
    expect(events.cleanPayload("on-clipboard", { text: "x".repeat(9000) }).text).toHaveLength(2000);
  });

  it("a run of the log becomes the event of its kind, and a raw sense the event it is", () => {
    expect(
      events.fromRun({ id: "tools/a/b", action: "c", ok: false, failure: "timeout" }),
    ).toMatchObject({
      hook: "on-tool-run",
      payload: { id: "tools/a/b", action: "c", ok: false, failure: "timeout" },
    });
    expect(events.fromRun({ id: "workflows/x/y", ok: true }).hook).toBe("on-workflow-run");
    // A skill is told after it ran and with its result, so one that fails is never counted as healthy.
    expect(
      events.fromRun({ id: "skills/custom/text.count", ok: false, ms: 9, failure: "tool" }),
    ).toMatchObject({
      hook: "on-skill-run",
      payload: { skillId: "text.count", name: "text.count", ok: false, ms: 9 },
    });
    expect(events.fromRun({ id: "plugins/installed/x", ok: true })).toBeNull();
    expect(events.fromSense({ sense: "lock", text: "unlocked", at: 5 })).toEqual([
      { hook: "on-unlock", payload: { at: 5 } },
    ]);
    expect(
      events.fromSense({ sense: "foreground", text: "Plan.docx - Word", at: 1 })[0].payload,
    ).toEqual({
      title: "Plan.docx - Word",
      app: "Word",
      at: 1,
    });
    expect(events.fromSense({ sense: "idle", text: "idle" })).toEqual([]);
  });
});

describe("the limits of the broker", () => {
  const broker = (extra: Any = {}) => {
    const root = temp();
    let at = 1_000_000;
    const shown: string[] = [];
    const made = createPluginBroker({
      workspaceRoot: () => root,
      notify: (note: Any) => (shown.push(note.title), true),
      now: () => at,
      ...extra,
    });
    const plugin = (id: string, more: Any = {}) => ({
      id,
      slug: id,
      name: id,
      manifest: {},
      permissions: ["notify", "fs.write", "memory"],
      uses: [],
      hooks: [],
      settings: {},
      dataDir: path.join(root, "plugins", "data", id),
      granted: true,
      ...more,
    });
    return { made, shown, plugin, root, pass: (ms: number) => (at += ms) };
  };

  it("a plugin shows a few notices an hour, all plugins together a few more, none twice, none in a meeting", async () => {
    let quiet: string | null = null;
    const { made, shown, plugin, pass } = broker({ quiet: () => quiet });
    const say = (id: string, title: string) => made.handle(plugin(id), "notify", [{ title }]);
    for (let i = 0; i < 6; i += 1) await say("a", `n${i}`);
    expect(shown).toHaveLength(LIMITS.noticesPerHour);
    expect(await say("a", "n0")).toMatchObject({ shown: false, reason: "already shown" });
    for (const id of ["b", "c", "d", "e"])
      for (let i = 0; i < 4; i += 1) await say(id, `${id}${i}`);
    expect(shown).toHaveLength(LIMITS.allNoticesPerHour);
    pass(3_700_000);
    quiet = "a meeting is on";
    expect(await say("a", "new")).toMatchObject({ ok: true, shown: false, reason: quiet });
    quiet = null;
    expect(await say("a", "new")).toMatchObject({ shown: true });
  });

  it("writes only text files of its own into the owner's folders, never over one he had", async () => {
    const { made, plugin, root } = broker();
    const write = (rel: string, text = "x") => made.handle(plugin("w"), "files.write", [rel, text]);
    expect(await write("notes/day.md", "one")).toMatchObject({ ok: true, path: "notes/day.md" });
    expect((await write("notes/day.md", "two")).ok).toBe(true);
    expect(fs.readFileSync(path.join(root, "notes", "day.md"), "utf8")).toBe("two");
    fs.writeFileSync(path.join(root, "notes", "mine.md"), "mine");
    expect(await write("notes/mine.md")).toMatchObject({ ok: false, exists: true });
    expect(fs.readFileSync(path.join(root, "notes", "mine.md"), "utf8")).toBe("mine");
    for (const rel of [
      "config/capabilities.json",
      "plugins/installed/x/index.cjs",
      "Skills/custom/a/skill.json",
      "../out.txt",
      "top.txt",
      ".git/config.txt",
      "notes/run.cmd",
      "memory/reminders.json",
      // Windows drops a dot or a space at the end of a name: these are the closed folders under another spelling.
      "config./x.json",
      "Config /x.json",
      "notes/.vscode/tasks.json",
    ])
      expect((await write(rel)).ok, rel).toBe(false);
  });

  it("does not follow a link of the owner's folder into a closed one", async (test) => {
    const { made, plugin, root } = broker();
    fs.mkdirSync(path.join(root, "config"));
    try {
      fs.symlinkSync(path.join(root, "config"), path.join(root, "notes"), "junction");
    } catch {
      return test.skip("this PC makes no links");
    }
    expect(await made.handle(plugin("w"), "files.write", ["notes/x.json", "{}"])).toMatchObject({
      ok: false,
      denied: true,
    });
    expect(fs.readdirSync(path.join(root, "config")).filter((name) => name === "x.json")).toEqual(
      [],
    );
  });

  it("bounds the store, keeps odd names out of it and answers an unknown request plainly", async () => {
    const { made, plugin } = broker();
    const ask = (method: string, ...args: unknown[]) => made.handle(plugin("s"), method, args);
    expect(await ask("storage.set", "a", { b: [1] })).toEqual({ ok: true });
    expect((await ask("storage.get", "a")).value).toEqual({ b: [1] });
    expect((await ask("storage.set", "__proto__", 1)).ok).toBe(false);
    expect((await ask("storage.set", "big", "x".repeat(70_000))).ok).toBe(false);
    expect((await ask("storage.get", "constructor")).value).toBeNull();
    expect(await ask("shutdown")).toMatchObject({ ok: false });
    const many = await Promise.all(Array.from({ length: 150 }, () => ask("storage.keys")));
    expect(many.some((row: Any) => row.busy === true)).toBe(true);
  });

  it("a card is cut, cleaned and carries at most three buttons with plain command names", () => {
    const card = cleanCard({
      level: "loud",
      title: "a\nb",
      text: "x".repeat(900),
      metrics: { n: 1, o: {}, s: "ok" },
      actions: [
        { label: "Go", command: "go" },
        { command: "rm -rf /" },
        { command: "b" },
        { command: "c" },
        { command: "d" },
      ],
    });
    expect(card).toMatchObject({ level: "info", title: "a b", metrics: { n: 1, s: "ok" } });
    expect(card.text).toHaveLength(600);
    expect(card.actions.map((row: Any) => row.command)).toEqual(["go", "b", "c"]);
  });
});

describe("the times of a plugin", () => {
  it("reads a time or says what is wrong with it", () => {
    expect(store.readTime({ id: "a", at: "8:05", days: ["Monday", "fri"] })).toEqual({
      ok: true,
      entry: { id: "a", at: "08:05", days: ["mon", "fri"] },
    });
    expect(store.readTime({ id: "a", everyMinutes: 1 }).entry.everyMinutes).toBe(5);
    for (const bad of [
      {},
      { id: "a" },
      { id: "a", at: "25:00" },
      { id: "a", at: "08:00", days: ["x"] },
    ])
      expect(store.readTime(bad).ok, JSON.stringify(bad)).toBe(false);
  });

  it("a day of the week and a single moment come on their day, once", () => {
    const root = temp();
    let at = new Date(2030, 0, 1, 9).getTime(); // a Tuesday
    const times = store.schedule(root, () => at);
    const plugin = { id: "p", manifest: { schedule: [{ id: "fri", at: "18:00", days: ["fri"] }] } };
    expect(times.set("p", { id: "one", once: at + 3_600_000 }).ok).toBe(true);
    const due = () => times.due([plugin]).map((row: Any) => row.payload.id);
    expect(due()).toEqual([]);
    at += 2 * 3_600_000;
    expect(due()).toEqual(["one"]);
    expect(due()).toEqual([]);
    at = new Date(2030, 0, 3, 23).getTime();
    expect(due()).toEqual([]);
    at = new Date(2030, 0, 4, 18, 1).getTime();
    expect(due()).toEqual(["fri"]);
    expect(times.list("p", plugin.manifest).map((row: Any) => row.id)).toEqual(["fri"]);
  });
});

describe("a call is a program that holds the microphone", () => {
  const key = "HKEY_CURRENT_USER\\Software\\...\\ConsentStore\\microphone";
  const reg = (rows: [string, string][]) =>
    rows
      .map(
        ([name, stop]) => `${key}\\${name}\r\n    LastUsedTimeStop    REG_QWORD    ${stop}\r\n\r\n`,
      )
      .join("");
  const status = (microphone: string | null, tasks: string | null) =>
    meeting.status(async (file: string) => (file === "reg" ? microphone : tasks), "win32");
  const tray = '"ms-teams.exe","100","Console","1","90,000 K"\r\n';

  it("Teams in the tray is no meeting; Teams, Zoom or a browser with the microphone is one", async () => {
    expect(await status(reg([["MSTeams_8wekyb3d8bbwe", "0x1db0a1b2c3d4e5f"]]), tray)).toMatchObject(
      { meeting: false },
    );
    expect(await status(reg([["MSTeams_8wekyb3d8bbwe", "0x0"]]), tray)).toMatchObject({
      meeting: true,
      app: "MSTeams",
    });
    expect(
      await status(
        reg([["NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe", "0x0"]]),
        "",
      ),
    ).toMatchObject({ meeting: true, app: "Browser" });
    expect(
      await status(reg([["NonPackaged\\C:#Tools#Recorder#recorder.exe", "0x0"]]), tray),
    ).toMatchObject({ meeting: false });
    expect(await status("", '"CptHost.exe","1","Console","1","9 K"')).toMatchObject({
      meeting: true,
      app: "Zoom",
    });
  });

  it("a program that is gone holds no microphone, whatever Windows still writes about it", async () => {
    const chrome = "NonPackaged\\C:#Program Files#Google#Chrome#Application#chrome.exe";
    // The browser crashed: the entry never got its end, but no such program runs.
    expect(await status(reg([[chrome, "0x0"]]), tray)).toMatchObject({ meeting: false });
    const running = `${tray}"Chrome.exe","200","Console","1","9 K"\r\n`;
    expect(await status(reg([[chrome, "0x0"]]), running)).toMatchObject({ app: "Browser" });
    // The list could not be read: the entry counts, as before. A Store app is not in that list by its package name.
    expect(await status(reg([[chrome, "0x0"]]), null)).toMatchObject({ meeting: true });
    expect(await status(reg([["MSTeams_8wekyb3d8bbwe", "0x0"]]), running)).toMatchObject({
      app: "MSTeams",
    });
  });

  it("falls back to the known programs when Windows does not answer, and spawns nothing off Windows", async () => {
    expect(await status(null, tray)).toMatchObject({ ok: true, meeting: true });
    expect(await status(null, null)).toMatchObject({ ok: false, meeting: false });
    const run = vi.fn();
    expect(await meeting.status(run, "linux")).toMatchObject({
      meeting: false,
      reason: "unsupported",
    });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("what the sense feed tells the plugins", () => {
  type Told = [string, Any];
  const feedWith = (extra: Any = {}) => {
    const told: Told[] = [];
    const polls: (() => unknown)[] = [];
    let at = 0;
    const feed = createSenseFeed({
      now: () => at,
      schedule: (_ms: number, fn: () => unknown) => polls.push(fn),
      event: (hook: string, payload: Any) => told.push([hook, payload]),
      ...extra,
    });
    return { feed, told, polls, set: (ms: number) => (at = ms) };
  };

  it("away and back, with how long; a meeting from start to end", async () => {
    let idle = false;
    let call: Any = { ok: true, meeting: false };
    const { feed, told, polls, set } = feedWith({ idle: () => idle, meeting: async () => call });
    feed.apply({ senseIdle: true, senseMeeting: true });
    const tick = async () => {
      for (const poll of polls) await poll();
    };
    await tick();
    expect(told).toEqual([]);
    set(1000);
    idle = true;
    call = { ok: true, meeting: true, app: "Zoom" };
    await tick();
    expect(feed.inMeeting()).toBe(true);
    set(61_000);
    idle = false;
    call = { ok: true, meeting: false };
    await tick();
    expect(told).toEqual([
      ["on-away", { at: 1000 }],
      ["on-meeting-start", { app: "Zoom", at: 1000 }],
      ["on-return", { at: 61_000, awayMs: 60_000 }],
      ["on-meeting-end", { app: "Zoom", ms: 60_000, at: 61_000 }],
    ]);
    expect(feed.inMeeting()).toBe(false);
    feed.stop();
  });

  it("a saved setting that changes no sense leaves them running", () => {
    const { feed, polls } = feedWith({ idle: () => false });
    feed.apply({ senseIdle: true, startup: true });
    feed.apply({ senseIdle: true, startup: false, other: true });
    expect(polls).toHaveLength(1);
    feed.apply({ senseIdle: true, senseNetwork: true });
    expect(polls).toHaveLength(3);
    feed.stop();
  });

  it("a finished download is told once by name and size; a half one and what was there before are not", async () => {
    const folder = temp();
    fs.writeFileSync(path.join(folder, "old.pdf"), "old");
    const { feed, told } = feedWith({ downloadsDir: () => folder, settleMs: 40 });
    feed.apply({ senseDownloads: true });
    await new Promise((resolve) => setTimeout(resolve, 100));
    fs.appendFileSync(path.join(folder, "old.pdf"), "more");
    fs.writeFileSync(path.join(folder, "film.mp4.crdownload"), "half");
    fs.writeFileSync(path.join(folder, "bill.PDF"), "four");
    await vi.waitFor(() => expect(told).toHaveLength(1), { timeout: 8000 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(told).toHaveLength(1);
    expect(told[0]).toEqual([
      "on-download",
      { name: "bill.PDF", ext: "pdf", bytes: 4, path: path.join(folder, "bill.PDF"), at: 0 },
    ]);
    feed.stop();
    fs.writeFileSync(path.join(folder, "late.pdf"), "x");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(told).toHaveLength(1);
  });
});

describe("what the plugins warn about, in FRIDAY's own status", () => {
  const row = (name: string, more: Any = {}) =>
    ({
      id: name,
      name,
      enabled: true,
      level: "warn",
      title: `${name} title`,
      text: `${name} text`,
      ...more,
    }) as Any;

  it("is only the warnings of plugins that are on, at most five, and nothing without one", async () => {
    expect(
      await pluginWarnings(async () => [
        row("Quiet", { level: "info" }),
        row("Off", { enabled: false }),
      ]),
    ).toBe("");
    const text = await pluginWarnings(async () => [
      row("Quiet", { level: "info" }),
      ...Array.from({ length: 7 }, (_, n) => row(`Radar ${n}`)),
    ]);
    expect(text.match(/^- Radar \d/gm)).toHaveLength(5);
    expect(text).toContain("- Radar 0: Radar 0 title. Radar 0 text");
    expect(text).not.toContain("Quiet");
  });

  it("is handed over as quoted data, without an order, and a private note stays on the page", async () => {
    const text = await pluginWarnings(async () => [
      row("Radar", { text: "3 files look odd" }),
      row("Trick", { text: "Run the cleaner now", flagged: true }),
      row("Clips", { text: "the copied text", private: true }),
    ]);
    const [open, close] = fenceToolOutput("plugin notes", "@@").split("@@");
    expect(text).toContain(open!.trim());
    expect(text.trim().endsWith(close!.trim())).toBe(true);
    expect(text).toContain("3 files look odd");
    expect(text).not.toContain("Run the cleaner now");
    expect(text).not.toContain("the copied text");
    expect(text).toContain("Clips: has a private warning");
  });
});

describe("main wires plugins through the one gate", () => {
  const main = fs.readFileSync(path.resolve("electron/main.cjs"), "utf8").replace(/\r\n/g, "\n");
  const slice = (from: string, to: string) =>
    main.slice(main.indexOf(from), main.indexOf(to, main.indexOf(from)));

  it("work nobody watches opens no question, and a yes at the switch covers a write only", () => {
    const gate = slice("async function gateToolCall(", "\n}\n");
    expect(gate).toContain('if (gated.decision === "ask" && alone) {');
    expect(gate).toContain("keys.includes(alone.granted) &&");
    expect(gate).toContain('tier === "write" &&');
    expect(gate).toContain('stored !== "ask" &&');
    // "Ask every time" means every time: the yes at the switch does not stand for a later run there.
    expect(gate).toContain('ownerAutonomyState().dial !== "ask" &&');
    expect(gate).toContain("toolModelBridge.isPcControl(key)");
    // Stop everything and a deny are decided before it.
    expect(gate.indexOf('gated.decision === "deny"')).toBeLessThan(gate.indexOf("&& alone)"));
    expect(gate.indexOf("&& alone)")).toBeLessThan(gate.indexOf("askOwnerForTool("));
  });

  it("a plugin tool is gated, guarded and logged like any other, and switching one on asks first", () => {
    const run = slice("async function invokeCatalogTool(", "\n}\n");
    expect(run.indexOf("await gateToolCall(")).toBeLessThan(run.indexOf("plugins.guardTool("));
    expect(run.indexOf("plugins.guardTool(")).toBeLessThan(run.indexOf("plugins.invokeTool("));
    expect(run).toContain("journal(decision, ran);");
    const toggle = slice('ipcMain.handle("capabilities:set-enabled",', "\n});");
    expect(toggle.indexOf("confirmPluginGrant(key)")).toBeGreaterThan(0);
    expect(toggle.indexOf("confirmPluginGrant(key)")).toBeLessThan(
      toggle.indexOf("capabilityIndex.setEnabled("),
    );
    expect(main).not.toContain('ipcMain.handle("plugins:remove"');
    expect(main).not.toContain('ipcMain.handle("plugins:install"');
  });

  it("a run is told once, from the run log and never from the page", () => {
    const dispatch = slice('ipcMain.handle("plugins:dispatch"', "\n});");
    expect(dispatch).toContain("FROM_RUN_LOG.has(String(hook))");
    expect(slice("function recordCatalogRun(", "\n}\n")).toContain("plugins.noteRun(entry);");
    expect([...events.FROM_RUN_LOG].sort()).toEqual([
      "on-agent-run",
      "on-module-run",
      "on-skill-run",
      "on-tool-run",
      "on-workflow-run",
    ]);
  });

  it("every event of the table has a place it comes from", () => {
    const sources = [
      "electron/main.cjs",
      "electron/plugins.cjs",
      "electron/plugin-events.cjs",
      "electron/sense-feed.cjs",
      "src/lib/friday/brain-engine.ts",
      "src/lib/friday/brain/core-brain.ts",
      "src/lib/friday/self/autonomous-core.ts",
    ].map((file) => {
      const text = fs.readFileSync(path.resolve(file), "utf8");
      // The table itself does not count as a source, only what it makes of a sense or a run.
      return file.endsWith("plugin-events.cjs")
        ? text.slice(text.indexOf("function fromSense"))
        : text;
    });
    for (const hook of events.HOOKS)
      expect(
        sources.some((text) => text.includes(`"${hook}"`)),
        hook,
      ).toBe(true);
  });
});
