/**
 * Every plugin that ships, in the real host: it fires on each of its events with realistic payloads, never stores a
 * secret, its card is a valid note for the Plugins page, a Test touches nothing real, and the notes come warnings first.
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { removeReleased } from "./helpers/released";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
type Any = any;
const plugins = require("../../electron/plugins.cjs") as Any;
const { samplePayload } = require("../../electron/plugin-events.cjs") as Any;

const temps: string[] = [];
afterAll(async () => {
  await plugins.stopAll("test");
  for (const dir of temps) await removeReleased(dir);
});

const SECRET = `gh${"p_"}${"Zq7".repeat(13)}`;
const PAYLOAD: Record<string, unknown> = {
  "on-app-start": {},
  "on-app-quit": {},
  "on-turn-start": { runId: "r1", intent: "chat" },
  "on-turn-complete": { runId: "r1", ms: 1200, ok: true },
  "on-error": { runId: "r1", error: `token ${SECRET} failed at C:\\x\\y 123`, ms: 40 },
  "on-idle": { at: 1, discovered: 2, researched: 1, note: "studied the repo" },
  "on-skill-run": { skillId: "health-calc", name: "health", ok: false, detail: "x" },
  "on-file-change": { component: "skills", file: "a.json", relative: "skills/a.json", at: 1 },
  "on-clipboard": { text: `my key ${SECRET} is here`, chars: 60, link: false },
  "on-window": { title: `token ${SECRET} - Editor`, app: "Editor" },
};

function manifests() {
  const dir = path.join(ROOT, "plugins", "core");
  return fs
    .readdirSync(dir)
    .map((id) => path.join(dir, id, "plugin.json"))
    .filter((f) => fs.existsSync(f))
    .map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
}
const hookNames = (m: Any): string[] => (m.hooks ?? []).map((one: Any) => one.hook ?? one);
/** What FRIDAY gives a plugin when no window is open around it: no tool answers, a notice is shown. */
const services = (ws: string): Any => ({
  log: () => {},
  emit: () => {},
  on: () => () => {},
  kernel: async () => ({}),
  workspaceRoot: () => ws,
  isHalted: () => false,
  senseOn: () => true,
  broker: {
    notify: () => true,
    desk: async () => ({ ok: true, tasks: [] }),
    kernel: async () => ({}),
    runTool: async () => ({ ok: false, offline: true, error: "Not here." }),
  },
});

describe("shipped plugins in the host", () => {
  const all = manifests();

  it("each fires on its events, leaves a valid card, and never stores a secret", async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pl-lib-"));
    temps.push(ws);
    fs.writeFileSync(path.join(ws, "README.md"), "# demo\n");
    fs.writeFileSync(path.join(ws, "a.js"), `// TODO fix\nconst k = "${SECRET}";\r\n`);
    const roots = { appRoot: ROOT, workspaceRoot: ws };
    let fired = 0;
    for (const m of all) {
      const id = `plugins/core/${m.id}`;
      expect(plugins.setGrant(roots, id, true).ok, id).toBe(true);
      for (const hook of hookNames(m)) {
        const payload = PAYLOAD[hook] ?? m.samples?.[hook] ?? samplePayload(hook);
        for (let i = 0; i < 2; i++) {
          const r = await plugins.dispatch(roots, hook, payload, {
            allowDisabled: true,
            pluginId: id,
            services: services(ws),
          });
          const f = (r.fired ?? []) as { ok: boolean; error?: string }[];
          expect(f.length, `${m.id} ${hook}`).toBe(1);
          expect(f[0]!.ok, `${m.id} ${hook}: ${f[0]!.error}`).toBe(true);
          fired += 1;
        }
      }
      const dataDir = path.join(ws, "plugins", "data", m.id);
      if (!fs.existsSync(dataDir)) continue;
      const file = path.join(dataDir, "insight.json");
      if (fs.existsSync(file)) {
        const card = JSON.parse(fs.readFileSync(file, "utf8"));
        expect(["info", "good", "warn"]).toContain(card.level);
        expect(String(card.title).length, m.id).toBeGreaterThan(0);
        const doors = [...m.tools, ...m.commands].map((door: Any) => door.name);
        for (const action of card.actions ?? [])
          expect(doors, `${m.id} ${action.label}`).toContain(action.command);
      }
      for (const f of fs.readdirSync(dataDir))
        expect(fs.readFileSync(path.join(dataDir, f), "utf8"), `${m.id}/${f}`).not.toContain(
          SECRET,
        );
    }
    expect(fired).toBeGreaterThan(150);
  }, 600000);

  it("plugins.insights lists them for the page, warnings first", async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pl-ins-"));
    temps.push(ws);
    const roots = { appRoot: ROOT, workspaceRoot: ws };
    const say = (hook: string) =>
      plugins.dispatch(roots, hook, PAYLOAD[hook], { services: services(ws) });
    for (let i = 0; i < 5; i += 1) await say("on-error");
    await say("on-turn-complete");
    await say("on-file-change");
    const rows = plugins.insights(roots) as Any[];
    expect(rows.length).toBeGreaterThan(2);
    expect(rows[0]).toMatchObject({ id: "plugins/core/friday-insight", level: "warn" });
    const order = { warn: 0, info: 1, good: 2 } as Record<string, number>;
    const levels = rows.map((r) => order[r.level]!);
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
  }, 120000);

  it("one event reaches every plugin that hears it and is on, in the plugin order", async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pl-par-"));
    temps.push(ws);
    const roots = { appRoot: ROOT, workspaceRoot: ws };
    const r = await plugins.dispatch(roots, "on-turn-complete", PAYLOAD["on-turn-complete"], {
      services: services(ws),
    });
    const ids = (r.fired as { id: string }[]).map((f) => f.id);
    const expected = (plugins.list(roots) as Any[])
      .filter((p) => p.enabled && p.hooks.includes("on-turn-complete"))
      .map((p) => p.id);
    expect(expected.length).toBeGreaterThan(1);
    expect(ids).toEqual(expected);
  }, 120000);

  it("Test runs keep their files apart, report the card, and never change the real counters", async () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pl-test-"));
    temps.push(ws);
    const roots = { appRoot: ROOT, workspaceRoot: ws };
    const id = "plugins/core/friday-insight";
    const r = await plugins.dispatch(roots, "on-turn-complete", PAYLOAD["on-turn-complete"], {
      allowDisabled: true,
      pluginId: id,
      test: true,
    });
    expect(r.fired[0].ok, r.fired[0].error).toBe(true);
    expect(r.fired[0].insight.title).toBe("How FRIDAY is doing");
    const dir = path.join(ws, "plugins", "data", "friday-insight");
    expect(fs.existsSync(path.join(dir, "state.json"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "insight.json"))).toBe(false);
    expect(plugins.insights(roots).some((row: Any) => row.id === id)).toBe(false);
  }, 60000);

  it("a warning nobody refreshed for a day is shown as info", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "friday-pl-ttl-"));
    temps.push(ws);
    const dir = path.join(ws, "plugins", "data", "break-coach");
    fs.mkdirSync(dir, { recursive: true });
    const note = {
      level: "warn",
      title: "Take a break",
      text: "x",
      at: Date.now() - 30 * 3600_000,
    };
    fs.writeFileSync(path.join(dir, "insight.json"), JSON.stringify(note));
    const row = (plugins.insights({ appRoot: ROOT, workspaceRoot: ws }) as Any[]).find((r) =>
      r.id.endsWith("break-coach"),
    );
    expect(row.level).toBe("info");
    fs.writeFileSync(path.join(dir, "insight.json"), JSON.stringify({ ...note, at: Date.now() }));
    const fresh = (plugins.insights({ appRoot: ROOT, workspaceRoot: ws }) as Any[]).find((r) =>
      r.id.endsWith("break-coach"),
    );
    expect(fresh.level).toBe("warn");
  });
});
