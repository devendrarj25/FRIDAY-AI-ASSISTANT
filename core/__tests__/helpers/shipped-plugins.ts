/**
 * The plugins FRIDAY ships, in the real plugin host with real closed processes, on a throwaway FRIDAY folder: switched on
 * and allowed the way the owner does it. What a plugin asks of FRIDAY's tools is answered by `answers` (one row for each
 * `<tool>#<action>`), under the rule of the real gate for work nobody watches: a change waits for his yes.
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";

type Any = any;
const require_ = createRequire(import.meta.url);
const plugins = require_(path.resolve("electron/plugins.cjs")) as Any;
const capabilities = require_(path.resolve("electron/capabilities.cjs")) as Any;
const engines = require_(path.resolve("electron/sandbox-engines.cjs")) as Any;
const tools = require_(path.resolve("electron/tools.cjs")) as Any;

const ROOT = path.resolve(".");
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const riskOf = new Map<string, string>();
for (const kit of tools.list({ appRoot: ROOT, workspaceRoot: null }).tools as Any[])
  for (const action of kit.actions) riskOf.set(`${kit.id}#${action.name}`, action.risk);

export type Answer = Any | ((args: Any) => Any);

export function pluginDesk() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "friday-shipped-plugins-"));
  const roots = { appRoot: ROOT, workspaceRoot: root };
  const notices: Any[] = [];
  const toolCalls: { id: string; args: Any; background: boolean }[] = [];
  const answers: Record<string, Answer> = {};
  const clock = { at: 0 };
  const realNow = Date.now.bind(Date);
  // FRIDAY's own clock of notices; the plugin gets the time of an event with the event.
  vi.spyOn(Date, "now").mockImplementation(() => clock.at || realNow());
  vi.spyOn(engines, "ensureSelected").mockResolvedValue({ id: "process", isolated: false });
  const services: Any = {
    log: () => {},
    emit: () => {},
    on: () => () => {},
    kernel: async () => ({}),
    workspaceRoot: () => root,
    isHalted: () => false,
    senseOn: () => true,
    recordRun: () => {},
    broker: {
      notify: (note: Any) => (notices.push(note), true),
      runTool: async (id: string, args: Any, how: Any) => {
        toolCalls.push({ id, args, background: how.background });
        const risk = riskOf.get(id);
        if (!risk) return { ok: false, error: `FRIDAY has no ${id}` };
        if (how.background && risk !== "safe" && !(risk === "write" && how.granted))
          return { ok: false, needsOwner: true, error: "This waits for you." };
        const answer = answers[id];
        if (answer === undefined) return { ok: false, offline: true, error: "No answer here." };
        const value = await (typeof answer === "function" ? answer(args) : answer);
        return value?.ok === false ? { value, ...value } : { ok: true, value };
      },
    },
  };
  plugins.resetRuntime();
  const file = (slug: string, name: string) => path.join(root, "plugins", "data", slug, name);
  const read = (slug: string, name: string) => {
    try {
      return JSON.parse(fs.readFileSync(file(slug, name), "utf8")) as Any;
    } catch {
      return null;
    }
  };
  return {
    root,
    roots,
    notices,
    toolCalls,
    answers,
    clock,
    services,
    plugins,
    turnOn(slug: string, granted = true) {
      const id = `plugins/installed/${slug}`;
      const on = capabilities.setEnabled(roots, id, true);
      if (!on.ok) throw new Error(on.error);
      if (granted) plugins.setGrant(roots, id, true);
    },
    /** The owner's own call of a tool or a button, with the arguments checked as chat checks them. */
    async say(slug: string, name: string, args: Any = {}) {
      const id = `plugins/installed/${slug}#${name}`;
      const call = plugins.resolveTool(roots, id, args);
      if (!call.ok) return call;
      const done = await plugins.invokeTool(roots, id, call.args, services);
      return done.value ? { ...done.value, ok: done.ok, error: done.error } : done;
    },
    /** One event as main sends it, to this plugin only. */
    async event(slug: string, hook: string, payload: Any = {}) {
      if (payload.at) clock.at = payload.at;
      const sent = await plugins.dispatch(roots, hook, payload, {
        services,
        pluginId: `plugins/installed/${slug}`,
      });
      const row = sent.fired?.[0];
      if (!row?.ok) throw new Error(`${slug} ${hook}: ${row?.error || sent.error}`);
      return row.result as Any;
    },
    card: (slug: string) => read(slug, "insight.json"),
    kept: (slug: string) => read(slug, "storage.json")?.state ?? null,
    /** Everything the plugin wrote on the disk, as text. */
    written(slug: string) {
      const dir = path.dirname(file(slug, "x"));
      return fs.existsSync(dir)
        ? fs
            .readdirSync(dir)
            .map((name) => fs.readFileSync(path.join(dir, name), "utf8"))
            .join("\n")
        : "";
    },
    async close() {
      await plugins.stopAll("test");
      plugins.resetRuntime();
      vi.restoreAllMocks();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
export type PluginDesk = ReturnType<typeof pluginDesk>;
