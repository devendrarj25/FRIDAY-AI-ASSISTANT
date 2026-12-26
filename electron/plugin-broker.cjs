/**
 * FRIDAY · what a plugin may ask of her (`ctx.friday`), decided here in the main process.
 *
 * A plugin has no hands of its own: it runs in a closed process and sends a request, and this module says yes or no from
 * its permissions, the owner's yes (plugin-store.cjs) and the limits below. A tool call goes through the same gate as any
 * other call: nothing here allows what the gate would not. Work that nobody is watching (an event, a time that came)
 * never opens a question: a change the owner did not allow when he switched the plugin on is refused with `needsOwner`,
 * and the plugin can offer it as a button on its card instead.
 *
 * Every answer is plain data with `ok`; nothing here throws at a plugin.
 */
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const permissions = require("./plugin-permissions.cjs");
const { redact, clean } = require("./plugin-events.cjs");
const store = require("./plugin-store.cjs");

const HOUR = 3_600_000;
const LIMITS = Object.freeze({
  noticesPerHour: 4,
  noticesPerDay: 12,
  allNoticesPerHour: 12,
  sameNoticeMs: 6 * HOUR,
  callsPerMinute: 120,
  toolCallsPerMinute: 30,
  answerBytes: 256 * 1024,
  fileBytes: 1024 * 1024,
});

/** Where a plugin may not write in the FRIDAY folder: code FRIDAY runs, her settings and records, and other stores. */
const CLOSED_FOLDERS = new Set([
  "security",
  "config",
  "plugins",
  "skills",
  "agents",
  "tools",
  "modules",
  "workflows",
  "models",
  "memory",
  "database",
  "brain-data",
  "conversations",
  "logs",
  "backup",
  "system",
  "updates",
  "updater",
  "releases",
  "temporary",
  "electron",
  "kernel",
  "src",
  "core",
  "scripts",
  "resources",
  "public",
  "installer",
  "builder",
  "node_modules",
]);
const PLAIN_FILE = /\.(?:txt|md|csv|tsv|json|html?|ics|vcf|xml|ya?ml|log|srt|vtt)$/i;

const fail = (error, extra = {}) => ({ ok: false, error, ...extra });
const line = (value, max) =>
  redact(value ?? "")
    .replace(/[\u0000-\u001f\u007f\u200b\u200e\u200f\u202a-\u202e\u2060-\u2069\ufeff]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);

/** The visible note of a plugin, cleaned: what the page, FRIDAY and the owner read. */
function cleanCard(raw, fallbackTitle = "") {
  const card = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const metrics = {};
  for (const [key, value] of Object.entries(
    card.metrics && typeof card.metrics === "object" ? card.metrics : {},
  ).slice(0, 12))
    if (["number", "string", "boolean"].includes(typeof value))
      metrics[line(key, 40)] = typeof value === "string" ? line(value, 120) : value;
  const actions = (Array.isArray(card.actions) ? card.actions : [])
    .filter((entry) => entry && /^[\w.:-]{1,60}$/.test(String(entry.command || "")))
    .slice(0, 3)
    .map((entry) => ({
      label: line(entry.label || entry.command, 40),
      command: String(entry.command),
      args: clean(entry.args && typeof entry.args === "object" ? entry.args : {}),
    }));
  return {
    level: ["info", "good", "warn"].includes(card.level) ? card.level : "info",
    title: line(card.title, 120) || line(fallbackTitle, 120),
    text: line(card.text, 600),
    metrics,
    ...(actions.length ? { actions } : {}),
    at: Number(card.at) || 0,
  };
}

/**
 * @param {object} deps
 * @param {() => string|null} deps.workspaceRoot
 * @param {(note: {title, body, level, key, plugin}) => boolean} deps.notify  FRIDAY's own notices, under their own policy
 * @param {(service, op, args) => Promise<object>} deps.desk     the owner's tasks (desk-bridge.cjs)
 * @param {(method, params) => Promise<object>} deps.kernel
 * @param {(id, args, how) => Promise<object>} deps.runTool      one tool call through the one gate
 * @param {() => (string|null)} [deps.quiet]                    why notices wait now (a meeting, the owner's quiet hours)
 * @param {(id) => void} [deps.onCard]                          a card changed
 * @param {(line) => void} [deps.log]
 */
function createPluginBroker({
  workspaceRoot,
  notify = () => false,
  desk = async () => fail("Tasks are not available here."),
  kernel = async () => fail("FRIDAY's memory is not connected."),
  runTool = async () => fail("Tools are not available here."),
  quiet = () => null,
  onCard = () => undefined,
  log = () => undefined,
  now = Date.now,
}) {
  const times = new Map();
  const shownAt = new Map();

  /** One more of `key` inside `windowMs`, or false when it is full. */
  function take(key, limit, windowMs) {
    const at = now();
    const recent = (times.get(key) || []).filter((one) => at - one < windowMs);
    const free = recent.length < limit;
    if (free) recent.push(at);
    times.set(key, recent);
    return free;
  }
  const full = (key, limit, windowMs) => {
    const at = now();
    return (times.get(key) || []).filter((one) => at - one < windowMs).length >= limit;
  };

  const need = (plugin, permission) => {
    if (!permissions.has(plugin.permissions, permission))
      return fail(`This needs the permission “${permission}” in plugin.json.`, { denied: true });
    const entry = permissions.PERMISSIONS[permission];
    if ((entry.risk !== "safe" || entry.private) && !plugin.granted)
      return fail(`You have not allowed “${entry.label}” for ${plugin.name} yet.`, {
        denied: true,
        needsOwner: true,
      });
    return null;
  };

  function showNotice(plugin, raw) {
    const denied = need(plugin, "notify");
    if (denied) return denied;
    const title = line(raw?.title, 90) || plugin.name;
    const body = line(raw?.body ?? raw?.text, 240);
    if (!body && !raw?.title) return fail("A notice needs a title or a text.");
    const key = `${plugin.id}:${line(raw?.key, 80) || `${title}|${body}`}`;
    const held = (reason) => ({ ok: true, shown: false, reason });
    if (now() - (shownAt.get(key) ?? -Infinity) < LIMITS.sameNoticeMs) return held("already shown");
    const why = quiet();
    if (why) return held(String(why));
    const hourly = `notice:${plugin.id}`;
    if (
      full(hourly, LIMITS.noticesPerHour, HOUR) ||
      full(`day:${plugin.id}`, LIMITS.noticesPerDay, 24 * HOUR) ||
      full("notice:*", LIMITS.allNoticesPerHour, HOUR)
    )
      return held("too many notices");
    take(hourly, LIMITS.noticesPerHour, HOUR);
    take(`day:${plugin.id}`, LIMITS.noticesPerDay, 24 * HOUR);
    take("notice:*", LIMITS.allNoticesPerHour, HOUR);
    if (shownAt.size > 500) shownAt.clear();
    shownAt.set(key, now());
    const level = ["info", "good", "warn"].includes(raw?.level) ? raw.level : "info";
    const shown =
      notify({ title, body, level, key, plugin: plugin.id, name: plugin.name }) !== false;
    return shown ? { ok: true, shown: true } : held("not shown");
  }

  function setCard(plugin, raw) {
    const file = path.join(plugin.dataDir, "insight.json");
    if (raw === null || raw === undefined) fs.rmSync(file, { force: true });
    else {
      const card = { ...cleanCard(raw, plugin.name), at: now() };
      store.writeData(file, card);
    }
    onCard(plugin.id);
    return { ok: true };
  }

  async function useTool(plugin, rawId, args, { foreground }) {
    const denied = need(plugin, "tools");
    if (denied) return denied;
    const id = String(rawId || "").trim();
    if (!/^tools\/[a-z0-9-]+\/[a-z0-9._-]+#[a-z][a-z0-9_]*$/.test(id))
      return fail('Name one action of a tool, like "tools/system/windows-settings#battery".');
    if (!plugin.uses.includes(id) && !plugin.uses.includes(id.split("#")[0]))
      return fail(`“${id}” is not in the “uses” list of plugin.json, so it was not run.`, {
        denied: true,
      });
    if (!take(`tool:${plugin.id}`, LIMITS.toolCallsPerMinute, 60_000))
      return fail("Too many tool calls in a minute.", { busy: true });
    const plain = args && typeof args === "object" && !Array.isArray(args) ? args : {};
    const answer = await runTool(id, plain, {
      via: plugin.id,
      // Nobody is there to answer a question about an event: what the owner allowed at the switch counts, or nothing.
      background: !foreground,
      granted: plugin.granted && plugin.uses.includes(id),
    });
    const text = JSON.stringify(answer ?? null);
    if (text && text.length > LIMITS.answerBytes)
      return fail("The answer of that tool is too large for a plugin.", { truncated: true });
    return answer && typeof answer === "object" ? answer : fail("The tool gave no answer.");
  }

  function writeFile(plugin, rel, text) {
    const denied = need(plugin, "fs.write");
    if (denied) return denied;
    const root = workspaceRoot();
    if (!root) return fail("No FRIDAY workspace is selected.");
    const found = require("./workspace-file.cjs").locate(root, String(rel || ""));
    if (!found.ok) return fail(found.error || "That path is outside the FRIDAY folder.");
    const slashed = (from, to) => path.relative(from, to).replace(/\\/g, "/");
    const place = slashed(path.resolve(root), found.path);
    // The folder it really is: a link, a short name or "config." on Windows is no other door to a closed one.
    const { realPlace } = require("./toolkit-runtime.cjs");
    const real = slashed(realPlace(path.resolve(root)), realPlace(found.path));
    const closed = (one) => {
      const folders = one.toLowerCase().split("/").slice(0, -1);
      return (
        !folders.length ||
        folders.some((name) => name.startsWith(".") || /[. ]$/.test(name) || name.includes(":")) ||
        CLOSED_FOLDERS.has(folders[0])
      );
    };
    if (closed(place) || closed(real))
      return fail("A plugin writes only into your own folders, like documents or notes.", {
        denied: true,
      });
    if (!PLAIN_FILE.test(place)) return fail("A plugin writes only text files.", { denied: true });
    const body = String(text ?? "");
    if (Buffer.byteLength(body) > LIMITS.fileBytes) return fail("A file may be at most 1 MB.");
    if (fs.existsSync(found.path) && !store.wroteFile(root, plugin.id, place))
      return fail(`“${place}” is there already and is not this plugin's, so it was left alone.`, {
        exists: true,
      });
    fs.mkdirSync(path.dirname(found.path), { recursive: true });
    require("./safe-write.cjs").writeFileSafe(found.path, body, { keepBackup: false });
    const noted = store.noteFile(root, plugin.id, place);
    return noted.ok ? { ok: true, path: place, bytes: Buffer.byteLength(body) } : noted;
  }

  const ownerMemory = {
    search: async (plugin, query, k) => {
      const answer = await kernel("memory.search", {
        query: line(query, 300),
        k: Math.min(20, Math.max(1, Number(k) || 8)),
      });
      const rows = Array.isArray(answer?.results) ? answer.results : null;
      return rows
        ? { ok: true, items: rows.map((row) => clean(row)) }
        : fail(answer?.error || "FRIDAY's memory did not answer.");
    },
    add: async (plugin, text) => {
      const body = line(text, 1000);
      if (!body) return fail("There is nothing to remember.");
      const answer = await kernel("memory.add", {
        text: body,
        kind: `plugin:${plugin.slug}`,
        title: plugin.name,
      });
      return answer?.ok === false ? fail(answer.error || "It was not saved.") : { ok: true };
    },
  };

  const METHODS = {
    log: (plugin, [text]) => {
      log(`[plugin:${plugin.id}] ${line(text, 500)}`);
      return { ok: true };
    },
    notify: (plugin, [note]) =>
      showNotice(plugin, typeof note === "string" ? { title: note } : note),
    card: (plugin, [card]) => setCard(plugin, card),
    "desk.add": (plugin, [task]) =>
      need(plugin, "desk") ||
      desk("tasks", "add", [
        {
          title: line(task?.title ?? task, 200),
          dueAt: task?.dueAt ?? task?.due ?? null,
          note: line(task?.note ?? task?.notes, 400),
        },
      ]),
    "desk.list": async (plugin) => {
      const denied = need(plugin, "desk");
      if (denied) return denied;
      const answer = await desk("tasks", "list", [{ limit: 100 }]);
      return answer?.ok ? { ok: true, items: answer.tasks || [] } : answer;
    },
    "memory.add": (plugin, [text, meta]) =>
      need(plugin, "memory") || store.memory(plugin.dataDir, now).add(redact(text ?? ""), meta),
    "memory.search": (plugin, [query, k]) =>
      need(plugin, "memory") || store.memory(plugin.dataDir, now).search(query, k),
    "memory.list": (plugin) => need(plugin, "memory") || store.memory(plugin.dataDir, now).list(),
    "memory.forget": (plugin, [id]) =>
      need(plugin, "memory") || store.memory(plugin.dataDir, now).forget(id),
    "memory.owner.search": (plugin, args) =>
      need(plugin, "memory.owner") || ownerMemory.search(plugin, ...args),
    "memory.owner.add": (plugin, args) =>
      need(plugin, "memory.owner") || ownerMemory.add(plugin, ...args),
    tool: (plugin, [id, args], how) => useTool(plugin, id, args, how),
    "settings.get": (plugin, [key]) => ({
      ok: true,
      value: key === undefined ? plugin.settings : (plugin.settings[key] ?? null),
    }),
    "storage.get": (plugin, [key]) => store.storage(plugin.dataDir).get(key),
    "storage.set": (plugin, [key, value]) => store.storage(plugin.dataDir).set(key, value),
    "storage.delete": (plugin, [key]) => store.storage(plugin.dataDir).delete(key),
    "storage.keys": (plugin) => store.storage(plugin.dataDir).keys(),
    "schedule.set": (plugin, [time]) => {
      if (!plugin.hooks.includes("on-schedule"))
        return fail("A plugin that sets a time needs the “on-schedule” event in plugin.json.");
      return store.schedule(workspaceRoot(), now).set(plugin.id, time);
    },
    "schedule.cancel": (plugin, [id]) => store.schedule(workspaceRoot(), now).cancel(plugin.id, id),
    "schedule.list": (plugin) => ({
      ok: true,
      items: store.schedule(workspaceRoot(), now).list(plugin.id, plugin.manifest),
    }),
    "files.write": (plugin, [rel, text]) => writeFile(plugin, rel, text),
  };

  /**
   * One request of a plugin. `plugin` is what the host knows of it (never what the request says): `{ id, slug, name,
   * manifest, permissions, uses, hooks, settings, dataDir, granted }`. `foreground` is true only while the owner's own
   * call of this plugin is running.
   */
  async function handle(plugin, method, args, { foreground = false } = {}) {
    const run = Object.hasOwn(METHODS, method) ? METHODS[method] : null;
    if (!run) return fail(`FRIDAY has no “${line(method, 60)}” for plugins.`);
    if (!workspaceRoot()) return fail("No FRIDAY workspace is selected.");
    if (!take(`call:${plugin.id}`, LIMITS.callsPerMinute, 60_000))
      return fail("Too many requests in a minute.", { busy: true });
    try {
      return (await run(plugin, Array.isArray(args) ? args : [], { foreground })) ?? { ok: true };
    } catch (error) {
      return fail(line(error?.message || error, 300));
    }
  }

  return { handle };
}

module.exports = { createPluginBroker, cleanCard, LIMITS };
