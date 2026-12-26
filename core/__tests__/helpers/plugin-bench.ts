/**
 * One shipped plugin on a bench: its own code with the real broker, store, event table and argument check of the host, a
 * clock the test moves, and tools the test answers. For what takes a week; that the plugin also works in the closed
 * process of the host is tested beside it (plugins-daily-helpers.test.ts).
 */
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vitest";

const require_ = createRequire(import.meta.url);
type Any = any;
const { createPluginBroker } = require_(path.resolve("electron/plugin-broker.cjs")) as Any;
const store = require_(path.resolve("electron/plugin-store.cjs")) as Any;
const events = require_(path.resolve("electron/plugin-events.cjs")) as Any;
const { validateArgs } = require_(path.resolve("electron/tools.cjs")) as Any;

export type BenchOptions = {
  settings?: Record<string, unknown>;
  /** What a tool answers: a value, or a function of its arguments. Anything not named is out of reach. */
  tools?: Record<string, Any>;
  desk?: (service: string, op: string, args: Any[]) => Any;
  quiet?: () => string | null;
  granted?: boolean;
  /** Files of the workspace the plugin starts in. */
  files?: Record<string, unknown>;
};

export function pluginBench(slug: string, start: Date | string, options: BenchOptions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `friday-bench-${slug}-`));
  for (const [name, body] of Object.entries(options.files ?? {})) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), typeof body === "string" ? body : JSON.stringify(body));
  }
  const dir = path.resolve("plugins", "installed", slug);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8")) as Any;
  const id = `plugins/installed/${slug}`;
  const dataDir = path.join(root, "plugins", "data", slug);
  const settings: Record<string, unknown> = Object.fromEntries(
    Object.entries((manifest.settings ?? {}) as Record<string, Any>)
      .filter(([, field]) => field.default !== undefined)
      .map(([key, field]) => [key, field.default]),
  );
  Object.assign(settings, options.settings);
  const hooks = manifest.hooks.map((one: Any) => (typeof one === "string" ? one : one.hook));
  const notices: Any[] = [];
  const calls: { id: string; args: Any; background: boolean }[] = [];
  const now = () => Date.now();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(start) });

  const broker = createPluginBroker({
    workspaceRoot: () => root,
    notify: (note: Any) => (notices.push({ ...note, at: now() }), true),
    desk: async (service: string, op: string, args: Any[]) =>
      options.desk ? options.desk(service, op, args) : { ok: true, tasks: [] },
    runTool: async (tool: string, args: Any, how: Any) => {
      calls.push({ id: tool, args, background: how.background });
      const answer = options.tools?.[tool];
      if (answer === undefined)
        return { ok: false, offline: true, error: "This tool is not here." };
      const value = typeof answer === "function" ? await answer(args) : answer;
      return value?.ok === false ? value : { ok: true, value };
    },
    quiet: options.quiet ?? (() => null),
    now,
  });
  const self = {
    id,
    slug,
    name: manifest.name,
    manifest,
    permissions: manifest.permissions,
    uses: manifest.uses ?? [],
    hooks,
    settings,
    dataDir,
    granted: options.granted ?? true,
  };
  let foreground = false;
  const call =
    (method: string) =>
    async (...args: Any[]) =>
      // What crosses to the main process is plain data.
      structuredClone(
        await broker.handle(self, method, structuredClone(args), { foreground: foreground }),
      );
  const own = (name: string) => path.join(dataDir, path.basename(name));
  const doors = new Map<string, (args: Any) => Any>();
  const inWorkspace = (rel: string) => {
    if (!manifest.permissions.includes("fs.read")) throw new Error("no fs.read permission");
    const target = path.resolve(root, rel);
    if (path.relative(root, target).startsWith("..")) throw new Error("path escapes workspace");
    return target;
  };
  const ctx = {
    id,
    manifest,
    paths: { plugin: dir, data: dataDir, workspace: root },
    settings,
    log: () => {},
    tools: { register: (name: string, fn: (args: Any) => Any) => doors.set(name, fn) },
    ipc: { register: (name: string, fn: (args: Any) => Any) => doors.set(name, fn) },
    fs: {
      readFile: (name: string) => fs.readFileSync(own(name), "utf8"),
      writeFile: (name: string, body: string) => {
        fs.mkdirSync(dataDir, { recursive: true });
        fs.writeFileSync(own(name), String(body));
      },
    },
    workspace: {
      readFile: (rel: string) => ({ text: fs.readFileSync(inWorkspace(rel), "utf8") }),
      walk: (rel: string) => {
        const base = inWorkspace(rel);
        return (fs.readdirSync(base, { recursive: true, withFileTypes: true }) as Any[])
          .map((entry) => {
            const full = path.join(entry.parentPath, entry.name);
            const info = fs.statSync(full);
            return {
              name: entry.name,
              relative: path.relative(root, full).split(path.sep).join("/"),
              directory: entry.isDirectory(),
              symlink: false,
              size: info.size,
              mtimeMs: info.mtimeMs,
            };
          })
          .filter((row) => !row.relative.startsWith("plugins/data"));
      },
    },
    friday: {
      notify: call("notify"),
      card: call("card"),
      tool: call("tool"),
      desk: { add: call("desk.add"), list: call("desk.list") },
      settings: { get: call("settings.get") },
      storage: { get: call("storage.get"), set: call("storage.set") },
      schedule: {
        set: call("schedule.set"),
        cancel: call("schedule.cancel"),
        list: call("schedule.list"),
      },
    },
  };
  const mod = require_(path.join(dir, manifest.entry)) as Any;
  mod.register?.(ctx);
  const door = (name: string) =>
    [...manifest.tools, ...manifest.commands].find((one: Any) => one.name === name);

  const bench = {
    root,
    manifest,
    notices,
    calls,
    settings,
    now,
    /** Moves the clock to a moment, or on by some milliseconds. */
    goTo: (when: Date | string | number) => void vi.setSystemTime(new Date(when)),
    wait: (ms: number) => void vi.setSystemTime(now() + ms),
    /** One event, with the fields the host lets through and only if this plugin may hear it. */
    emit: async (hook: string, payload: Any = {}, batch?: Any[]) => {
      if (!hooks.includes(hook)) throw new Error(`${slug} does not hear ${hook}`);
      const denied = events.deniedEvent(hook, manifest.permissions);
      if (denied) throw new Error(denied);
      const all = (batch ?? [payload]).map((one) =>
        events.cleanPayload(hook, { at: now(), ...one }),
      );
      return mod[hook]({ ...all.at(-1), batch: all, count: all.length, lost: 0 }, ctx);
    },
    /** The owner uses a tool or a button; the arguments pass the same check as in the app. */
    call: async (name: string, args: Any = {}) => {
      const facts = door(name);
      if (!facts) throw new Error(`${slug} declares no ${name}`);
      const checked = validateArgs(facts.params ?? { type: "object" }, args);
      if (!checked.ok) return { ok: false, invalid: true, error: checked.errors.join("; ") };
      foreground = true;
      try {
        return events.clean(await doors.get(name)!(checked.value ?? args)) as Any;
      } finally {
        foreground = false;
      }
    },
    /** A button of the card, as the page presses it. */
    press: async (label: string) => {
      const action = bench.card()?.actions?.find((one: Any) => one.label.startsWith(label));
      if (!action) throw new Error(`no button “${label}” on the card`);
      return bench.call(action.command, action.args);
    },
    /** Every time that came since the last look, as FRIDAY's tick brings them. */
    tick: async () => {
      const due = store.schedule(root, now).due([{ id, manifest }]);
      for (const { payload } of due) await bench.emit("on-schedule", payload);
      return due.map((one: Any) => one.payload.id) as string[];
    },
    /** Lets the clock run in steps with a tick at each. */
    run: async (ms: number, step = 10 * 60_000) => {
      const end = now() + ms;
      while (now() < end) {
        vi.setSystemTime(Math.min(end, now() + step));
        await bench.tick();
      }
    },
    card: (): Any => {
      const file = path.join(dataDir, "insight.json");
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
    },
    /** Everything the plugin has on the disk, as text. */
    disk: () =>
      fs.existsSync(dataDir)
        ? fs
            .readdirSync(dataDir)
            .map((name) => fs.readFileSync(path.join(dataDir, name), "utf8"))
            .join("\n")
        : "",
    doors: [...doors.keys()],
    end: () => {
      vi.useRealTimers();
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
  return bench;
}
export type PluginBench = ReturnType<typeof pluginBench>;
