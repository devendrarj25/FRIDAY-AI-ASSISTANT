// The knowledge, productivity, time and math toolkits: Weather, Knowledge & Dictionary, News & Feeds, Notes & Memory,
// Language Studio, Timers & Alarms, and Math, Units & Currency. Every network answer comes from a fixture through a
// fake fetch (no network), clocks are injected or pinned (pinKnowledgeClock), and the kernel is a fake.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { argsFor, chooseActions, resetToolIndex } from "../../src/lib/friday/brain/tool-router";
import { classifyPersonalSensitivity } from "../../src/lib/friday/self/memory-cues";
import { pinKnowledgeClock } from "./helpers/knowledge-clock";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const FIXTURES = path.join(__dirname, "fixtures", "toolkits");
const fixture = (name: string) => fs.readFileSync(path.join(FIXTURES, name), "utf8");

// Toolkit answers are loose JSON objects; the assertions below pin their shape.
type Result = any;
type Run = (input: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<Result>;

const KITS = {
  "tools/knowledge/weather": 7,
  "tools/knowledge/knowledge": 13,
  "tools/knowledge/news-feeds": 9,
  "tools/productivity/notes-memory": 7,
  "tools/productivity/language-studio": 10,
  "tools/time/timers": 9,
  "tools/math/math-units": 13,
} as const;

const manifest = (id: string): Result =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "tool.json"), "utf8"));
const kit = (id: string) =>
  require_(path.join(ROOT, id, "index.cjs")) as { run: Run; actions: string[] };
const runtimeModule = require_("../../electron/toolkit-runtime.cjs");

pinKnowledgeClock();

let tmp = "";
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-kits-knowledge-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

/**
 * A runtime whose fetch answers from `routes` (first URL substring that matches wins), with a public DNS answer and
 * an injected clock. `calls` records every URL and its headers; `offline` makes every request fail.
 */
function fakeRuntime(
  routes: Array<[string, string | (() => Response)]>,
  clock = { t: Date.now() },
) {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  const state = { offline: false };
  const runtime = runtimeModule.createRuntime({
    now: () => clock.t,
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetch: async (url: string, init: { headers?: Record<string, string> }) => {
      calls.push({ url: String(url), headers: { ...(init.headers || {}) } });
      if (state.offline) throw new Error("getaddrinfo ENOTFOUND");
      const hit = routes.find(([part]) => String(url).includes(part));
      if (!hit) return new Response("not found", { status: 404 });
      const body = hit[1];
      return typeof body === "function"
        ? body()
        : new Response(body, { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  return { runtime, calls, state, clock };
}

const ctxFor = (runtime: unknown, extra: Record<string, unknown> = {}) => ({
  root: tmp,
  folders: { workspace: tmp, read: [], write: [], readOnly: [] },
  deps: { runtime, ...extra },
});

describe("manifests", () => {
  it("ship the seven toolkits with their action counts, honest tiers and live-fact phrases", () => {
    for (const [id, count] of Object.entries(KITS)) {
      const m = manifest(id);
      expect(Object.keys(m.actions), id).toHaveLength(count);
      expect(kit(id).actions.sort(), id).toEqual(Object.keys(m.actions).sort());
      for (const [name, action] of Object.entries<Result>(m.actions)) {
        const where = `${id}#${name}`;
        expect(["safe", "write"], where).toContain(action.risk);
        expect(action.default, where).toBe(action.risk === "safe" ? "on" : "ask");
        expect(action.sensitive, where).toBe(false);
        expect(action.params.additionalProperties, where).toBe(false);
        expect(Array.isArray(action.phrases) && action.phrases.length >= 1, where).toBe(true);
        expect(action.phrases.length, where).toBeLessThanOrEqual(8);
      }
    }
    expect(manifest("tools/knowledge/weather").category).toBe("knowledge");
    expect(manifest("tools/productivity/notes-memory").category).toBe("productivity");
    const timers = manifest("tools/time/timers").actions;
    for (const name of ["timer", "timers", "cancel", "stopwatch", "pomodoro", "alarms", "notify"])
      expect(timers[name]!.risk, name).toBe("safe");
    for (const name of ["alarm", "remove_alarm"]) expect(timers[name]!.risk, name).toBe("write");
    // Live facts are network actions, and their phrases name the place and the day.
    const weather = manifest("tools/knowledge/weather").actions;
    expect(weather.rain_check!.network).toBe(true);
    expect(weather.rain_check!.phrases).toContain("will it rain in {place} {when}");
    expect(manifest("tools/math/math-units").actions.currency!.network).toBe(true);
    expect(manifest("tools/math/math-units").actions.evaluate!.network).toBeFalsy();
    // A Datamuse key, when one is needed, is only ever injected by the desktop.
    expect(manifest("tools/knowledge/knowledge").requires!.secrets).toEqual(["datamuse.key"]);
  });

  it("route live-fact and everyday requests to the right safe action, and leave talk alone", () => {
    const tools = require_("../../electron/tools.cjs") as {
      list: (roots: { appRoot: string; workspaceRoot: null }) => { tools: any[] };
    };
    const packs = tools.list({ appRoot: ROOT, workspaceRoot: null }).tools;
    resetToolIndex();
    const pick = (q: string) => {
      const [first] = chooseActions(q, packs);
      return first
        ? { id: `${first.tool.id}#${first.action?.name}`, args: argsFor(first, q) }
        : null;
    };
    expect(pick("will it rain in Jaipur tomorrow")).toMatchObject({
      id: "tools/knowledge/weather#rain_check",
      args: { ok: true, args: { place: "Jaipur", when: "tomorrow" } },
    });
    expect(pick("air quality in Delhi")).toMatchObject({
      id: "tools/knowledge/weather#air_quality",
      args: { ok: true, args: { place: "Delhi" } },
    });
    expect(pick("set a timer for 10 minutes")).toMatchObject({
      id: "tools/time/timers#timer",
      args: { ok: true, args: { minutes: 10 } },
    });
    expect(pick("synonyms of happy")).toMatchObject({
      id: "tools/knowledge/knowledge#synonyms",
      args: { ok: true, args: { word: "happy" } },
    });
    expect(pick("prime factors of 360")).toMatchObject({
      id: "tools/math/math-units#factor",
      args: { ok: true, args: { n: 360 } },
    });
    // The calculator keeps its everyday request.
    expect(pick("calculate the average of 3 4 5")?.id).toBe("tools/math/calc-time#calc");
    for (const talk of [
      "write a poem about the sea",
      "what are you doing tonight",
      "my plans for this week",
      "it took 5 minutes",
      "where is my file",
    ]) {
      const got = pick(talk);
      expect(got?.id ?? "", talk).not.toMatch(
        /^tools\/(knowledge|productivity|time\/timers|math\/math-units)\//,
      );
    }
  });
});

describe("shared bridge (lib/net)", () => {
  const net = require_("../../tools/knowledge/knowledge/lib/net.cjs");

  it("uses the runtime the desktop hands over, never a caller's root, and finds main-process modules", () => {
    const runtime = { marker: true };
    const deps = net.depsFromCtx({}, { root: tmp, runtime, toolkitId: "tools/time/timers" });
    expect(deps.runtime).toBe(runtime);
    expect(deps.toolCtx).toMatchObject({ root: tmp, toolkitId: "tools/time/timers" });
    // A test double in ctx.deps still wins over the desktop's runtime.
    const other = { other: true };
    expect(net.depsFromCtx({}, { runtime, deps: { runtime: other } }).runtime).toBe(other);
    // electron/ sits beside tools/ in the checkout and inside app.asar when installed: both are tried.
    expect(typeof net.electronModule("reminder-engine.cjs").storePath).toBe("function");
    expect(() => net.electronModule("no-such-module.cjs")).toThrow();
  });
});

describe("Weather", () => {
  const routes = (): Array<[string, string]> => [
    ["geocoding-api.open-meteo.com", fixture("open-meteo-geocode.json")],
    ["air-quality-api.open-meteo.com", fixture("open-meteo-air.json")],
    ["api.open-meteo.com/v1/forecast", fixture("open-meteo-forecast.json")],
  ];
  const weather = kit("tools/knowledge/weather");

  it("answers the weather now, a forecast, hourly, rain, air and sun with the attribution", async () => {
    const { runtime } = fakeRuntime(routes());
    const ctx = ctxFor(runtime);
    const now = await weather.run({ action: "current", place: "Jaipur" }, ctx);
    expect(now).toMatchObject({ ok: true, place: "Jaipur, Rajasthan, India", temperature: 24.4 });
    expect(now.answer).toMatch(/^Jaipur, Rajasthan, India: 24°C, partly cloudy/i);
    expect(now.attribution).toBe("Weather data by Open-Meteo.com (CC BY 4.0)");
    const rain = await weather.run(
      { action: "rain_check", place: "Jaipur", when: "tomorrow" },
      ctx,
    );
    expect(rain).toMatchObject({
      ok: true,
      when: "tomorrow",
      rain: true,
      verdict: "likely",
      chance: 70,
    });
    expect(rain.answer).toMatch(
      /^Yes, rain is likely in Jaipur, Rajasthan, India tomorrow \(70% chance, about 4\.2 mm\)/,
    );
    const today = await weather.run({ action: "rain_check", place: "Jaipur" }, ctx);
    expect(today).toMatchObject({ ok: true, when: "today", rain: false, verdict: "unlikely" });
    const days = await weather.run({ action: "forecast", place: "Jaipur", days: 3 }, ctx);
    expect(days.days).toHaveLength(3);
    const hours = await weather.run({ action: "hourly", place: "Jaipur", hours: 2 }, ctx);
    expect(hours.hours.map((h: Result) => h.time)).toEqual([
      "2026-12-20T14:00",
      "2026-12-20T15:00",
    ]);
    const air = await weather.run({ action: "air_quality", place: "Jaipur" }, ctx);
    expect(air).toMatchObject({ ok: true, usAqi: 162, band: "unhealthy" });
    const sun = await weather.run({ action: "sun", place: "Jaipur" }, ctx);
    expect(sun.answer).toMatch(/sunrise 07:12, sunset 17:39, 10 h 27 min of daylight/);
    const geo = await weather.run({ action: "geocode", name: "Jaipur" }, ctx);
    expect(geo.places[0]).toMatchObject({
      name: "Jaipur",
      lat: 26.91962,
      timezone: "Asia/Kolkata",
    });
  });

  it("caches 15 minutes on an injected clock, switches units, and asks for a place instead of guessing", async () => {
    const { runtime, calls, clock, state } = fakeRuntime(routes());
    const ctx = ctxFor(runtime);
    await weather.run({ action: "current", lat: 26.9, lon: 75.8 }, ctx);
    await weather.run({ action: "current", lat: 26.9, lon: 75.8 }, ctx);
    expect(calls.filter((c) => c.url.includes("/v1/forecast"))).toHaveLength(1);
    clock.t += 15 * 60 * 1000 + 1;
    await weather.run({ action: "current", lat: 26.9, lon: 75.8 }, ctx);
    expect(calls.filter((c) => c.url.includes("/v1/forecast"))).toHaveLength(2);
    // Offline with a stale copy: the last answer, marked cached and stale.
    clock.t += 16 * 60 * 1000;
    state.offline = true;
    const stale = await weather.run({ action: "current", lat: 26.9, lon: 75.8 }, ctx);
    expect(stale).toMatchObject({ ok: true, cached: true, stale: true });
    // Offline with nothing cached: an honest offline answer.
    const none = await weather.run({ action: "air_quality", lat: 10, lon: 10 }, ctx);
    expect(none).toMatchObject({ ok: false, offline: true });
    state.offline = false;
    const f = await weather.run({ action: "current", lat: 1, lon: 2, units: "imperial" }, ctx);
    expect(calls.at(-1)!.url).toContain("temperature_unit=fahrenheit");
    expect(f.units.temperature).toBe("°F");
    const ask = await weather.run({ action: "current" }, ctx);
    expect(ask).toMatchObject({ ok: false, needsPlace: true });
    const home = await weather.run(
      { action: "current" },
      ctxFor(runtime, {
        settings: { get: (key: string) => (key === "homeCity" ? "Jaipur" : null) },
      }),
    );
    expect(home).toMatchObject({ ok: true, place: "Jaipur, Rajasthan, India" });
    const owner = await weather.run(
      { action: "current", lat: 3, lon: 4 },
      ctxFor(runtime, {
        settings: { get: (key: string) => (key === "units" ? "imperial" : null) },
      }),
    );
    expect(owner.units.temperature).toBe("°F");
  });
});

describe("Knowledge & Dictionary", () => {
  const knowledge = kit("tools/knowledge/knowledge");
  const lib = require_("../../tools/knowledge/knowledge/lib/knowledge.cjs");

  it("summarises from the Action API with a Wikimedia User-Agent, and says when a page is missing", async () => {
    const { runtime, calls } = fakeRuntime([
      ["titles=Jaipur", fixture("wikipedia-action-extract.json")],
      ["titles=Qwzzxq", fixture("wikipedia-action-missing.json")],
    ]);
    const out = await knowledge.run({ action: "summary", title: "Jaipur" }, ctxFor(runtime));
    expect(out).toMatchObject({ ok: true, title: "Jaipur", source: "action-api" });
    expect(out.answer).toBe(
      "Jaipur is the capital and largest city of the north-western Indian state of Rajasthan. It is known as the Pink City. The city was founded in 1727.",
    );
    expect(calls[0]!.headers["user-agent"]).toBe(lib.WIKIMEDIA_UA);
    expect(lib.WIKIMEDIA_UA).toMatch(/^FRIDAY-desktop/);
    const missing = await knowledge.run(
      { action: "summary", title: "Qwzzxq Nowhere" },
      ctxFor(runtime),
    );
    expect(missing).toMatchObject({ ok: false, notFound: true });
  });

  it("uses Datamuse keyless before 2027-02-01 and only through the vault's injected key after", async () => {
    const before = Date.parse("2027-01-31T23:59:00Z");
    const after = Date.parse("2027-02-01T00:00:01Z");
    expect(lib.DATAMUSE_KEY_FROM).toBe(Date.parse("2027-02-01T00:00:00Z"));
    const { runtime, calls } = fakeRuntime([
      ["api.datamuse.com", fixture("datamuse-synonyms.json")],
    ]);
    // The pinned knowledge clock is before the key date, so the default clock is keyless too.
    const pinned = await knowledge.run({ action: "synonyms", word: "happy" }, ctxFor(runtime));
    expect(pinned.words).toEqual(["blessed", "blissful", "bright", "content"]);
    const keyless = await knowledge.run(
      { action: "synonyms", word: "glad" },
      ctxFor(runtime, { now: () => before }),
    );
    expect(keyless).toMatchObject({
      ok: true,
      attribution: "Words from the Datamuse API (datamuse.com)",
    });
    expect(calls.at(-1)!.headers["authorization"]).toBeUndefined();
    const noKey = await knowledge.run(
      { action: "synonyms", word: "happy" },
      ctxFor(runtime, { now: () => after }),
    );
    expect(noKey).toMatchObject({ ok: false, needsKey: true });
    expect(noKey.error).toMatch(/Secrets Vault as datamuse\.key/);
    const vaultCalls: string[] = [];
    const secrets = {
      has: (id: string) => id === "datamuse.key",
      fetch: async (id: string, url: string) => {
        vaultCalls.push(`${id} ${url}`);
        return { ok: true, status: 200, text: fixture("datamuse-synonyms.json") };
      },
    };
    const keyed = await knowledge.run(
      { action: "antonyms", word: "brave" },
      ctxFor(runtime, { now: () => after, secrets }),
    );
    expect(keyed).toMatchObject({ ok: true, words: ["blessed", "blissful", "bright", "content"] });
    expect(vaultCalls).toEqual([
      "datamuse.key https://api.datamuse.com/words?rel_ant=brave&max=15",
    ]);
  });

  it("strips HTML to plain words", () => {
    expect(lib.plain('<span class="searchmatch">Pink</span> City &amp; more&#39;s')).toBe(
      "Pink City & more's",
    );
  });
});

describe("News & Feeds", () => {
  const feeds = kit("tools/knowledge/news-feeds");
  // The same managed Python the runtime runs helpers with (the kernel's environment); without it the feed tests skip.
  const pythonExe = (): string | null => {
    try {
      const { resolveManagedPython } = require_("../../electron/python.cjs");
      return resolveManagedPython(ROOT).exe || null;
    } catch {
      return null;
    }
  };

  it.skipIf(!pythonExe())(
    "adds a feed after checking it, dedupes items, searches offline, and round-trips OPML",
    async () => {
      const { runtime } = fakeRuntime([
        ["news.example.org/rss", () => new Response(fixture("feed-rss.xml"), { status: 200 })],
        ["atom.example.org/feed", () => new Response(fixture("feed-atom.xml"), { status: 200 })],
        ["bad.example.org", () => new Response("<html>not a feed</html>", { status: 200 })],
      ]);
      const ctx = ctxFor(runtime);
      const bad = await feeds.run({ action: "add_feed", url: "https://bad.example.org/x" }, ctx);
      expect(bad.ok).toBe(false);
      expect(bad.error).toMatch(/^Not saved:/);
      const local = await feeds.run({ action: "add_feed", url: "http://127.0.0.1:8765/rss" }, ctx);
      expect(local.ok).toBe(false);
      const added = await feeds.run(
        { action: "add_feed", url: "https://news.example.org/rss", topic: "news" },
        ctx,
      );
      expect(added).toMatchObject({
        ok: true,
        feed: { name: "FRIDAY Test News", kind: "rss", topic: "news" },
      });
      const again = await feeds.run(
        { action: "add_feed", url: "https://news.example.org/rss" },
        ctx,
      );
      expect(again).toMatchObject({ ok: false, error: "That feed is already saved." });
      const read = await feeds.run({ action: "read", limit: 10 }, ctx);
      expect(read.untrusted).toBe(true);
      expect(read.items.map((i: Result) => i.guid)).toEqual(["b-2", "a-1"]);
      const found = await feeds.run({ action: "search_feeds", query: "monsoon" }, ctx);
      expect(found.items.map((i: Result) => i.title)).toEqual(["Monsoon reaches Kerala"]);
      // OPML: export what is saved, remove it, import it back (plus the Atom feed of the fixture file).
      const out = await feeds.run({ action: "opml_export" }, ctx);
      expect(out).toMatchObject({ ok: true, feeds: 1 });
      expect(fs.readFileSync(out.file, "utf8")).toContain('xmlUrl="https://news.example.org/rss"');
      await feeds.run({ action: "remove_feed", name: "FRIDAY Test News" }, ctx);
      expect((await feeds.run({ action: "feeds" }, ctx)).count).toBe(0);
      fs.copyFileSync(path.join(FIXTURES, "feeds.opml"), path.join(tmp, "feeds.opml"));
      const imported = await feeds.run({ action: "opml_import", path: "feeds.opml" }, ctx);
      expect(imported).toMatchObject({ ok: true, added: 2 });
      const list = await feeds.run({ action: "feeds" }, ctx);
      expect(list.feeds.map((f: Result) => f.name)).toEqual(["FRIDAY Test News", "Atom Blog"]);
      const outside = await feeds.run(
        { action: "opml_import", path: path.join(os.tmpdir(), "elsewhere.opml") },
        ctx,
      );
      expect(outside.ok).toBe(false);
      // A file far larger than any feed list is refused before it is read.
      fs.writeFileSync(path.join(tmp, "huge.opml"), Buffer.alloc(2 * 1024 * 1024 + 1, 32));
      const huge = await feeds.run({ action: "opml_import", path: "huge.opml" }, ctx);
      expect(huge).toMatchObject({ ok: false });
      expect(huge.error).toMatch(/larger than 2 MB/);
    },
  );

  it.skipIf(!pythonExe())(
    "builds Google News headline addresses and refuses a feed with a DOCTYPE",
    async () => {
      const { runtime, calls } = fakeRuntime([
        ["news.google.com", () => new Response(fixture("feed-rss.xml"), { status: 200 })],
        ["evil.example.org", () => new Response(fixture("feed-doctype.xml"), { status: 200 })],
      ]);
      const ctx = ctxFor(runtime);
      const top = await feeds.run({ action: "headlines", topic: "cricket", lang: "hi" }, ctx);
      expect(top).toMatchObject({ ok: true, untrusted: true, source: "Google News RSS" });
      expect(top.items).toHaveLength(2);
      expect(calls.at(-1)!.url).toBe(
        "https://news.google.com/rss/search?q=cricket&hl=hi-IN&gl=IN&ceid=IN:hi",
      );
      const evil = await feeds.run(
        { action: "add_feed", url: "https://evil.example.org/rss" },
        ctx,
      );
      expect(evil.ok).toBe(false);
      expect(evil.error).toMatch(/DOCTYPE/);
    },
  );
});

describe("Notes & Memory", () => {
  const notes = kit("tools/productivity/notes-memory");

  function fakeKernel(overrides: Record<string, (args: Result) => unknown> = {}) {
    const calls: Array<[string, Result]> = [];
    const kernelMethod = async (name: string, args: Result) => {
      calls.push([name, args]);
      if (overrides[name]) return overrides[name]!(args);
      if (name === "privacy.classify")
        return { level: /password/i.test(String(args.text)) ? "sensitive" : "public" };
      if (name === "memory.add") return { ok: true, backend: "chroma", id: args.id };
      if (name === "memory.remove") return { ok: true, removed: 1 };
      if (name === "memory.status") return { backend: "chroma", available: true, records: 3 };
      if (name === "memory.search")
        return {
          results: [
            { id: "m1", kind: "memory", title: "Tea", snippet: "Favourite tea is masala chai" },
            { id: "m2", kind: "private", title: "[private row]", snippet: "[private row]" },
            { id: "n1", kind: "note", title: "Groceries [note]", snippet: "milk, bread" },
          ],
        };
      return { ok: false, error: `"${name}" is not open to toolkits.` };
    };
    return { calls, kernelMethod };
  }

  it("classifies before it stores, refuses credentials, and tags notes", async () => {
    const k = fakeKernel();
    const ctx = { deps: { kernelMethod: k.kernelMethod, vault: null } };
    const saved = await notes.run(
      { action: "remember", text: "My favourite tea is masala chai" },
      ctx,
    );
    expect(saved).toMatchObject({ ok: true, vault: false });
    expect(k.calls.map(([n]) => n)).toEqual(["privacy.classify", "memory.add"]);
    const secret = await notes.run({ action: "remember", text: "my password is hunter2" }, ctx);
    expect(secret).toMatchObject({ ok: false, refused: true });
    expect(k.calls.filter(([n]) => n === "memory.add")).toHaveLength(1);
    const note = await notes.run(
      { action: "note_add", title: "Groceries", text: "milk, bread" },
      ctx,
    );
    expect(note.ok).toBe(true);
    const added = k.calls.filter(([n]) => n === "memory.add").at(-1)![1];
    expect(added).toMatchObject({ kind: "note", text: "milk, bread" });
    expect(added.title).toBe("Groceries [note]");
  });

  it("seals personal-sensitive words in the vault with a stub, and never stores when the vault is missing", async () => {
    const sealed: Array<[string, Result]> = [];
    const vault = {
      status: async () => ({ available: true }),
      set: async (id: string, entry: Result) => {
        sealed.push([id, entry]);
        return { ok: true };
      },
      remove: async () => undefined,
    };
    const k = fakeKernel();
    const health = await notes.run(
      { action: "remember", text: "I have diabetes and take insulin" },
      { deps: { kernelMethod: k.kernelMethod, vault } },
    );
    expect(health).toMatchObject({ ok: true, vault: true });
    expect(sealed[0]![1].text).toBe("I have diabetes and take insulin");
    expect(k.calls.find(([n]) => n === "memory.add")![1]).toMatchObject({
      text: "[private row]",
      kind: "private",
    });
    const k2 = fakeKernel();
    const refused = await notes.run(
      { action: "remember", text: "I have diabetes and take insulin" },
      { deps: { kernelMethod: k2.kernelMethod, vault: null } },
    );
    expect(refused.ok).toBe(false);
    expect(k2.calls.some(([n]) => n === "memory.add")).toBe(false);
  });

  it("answers private rows as stubs, lists notes, and is honest when no memory index is open", async () => {
    const k = fakeKernel();
    const ctx = { deps: { kernelMethod: k.kernelMethod, vault: null } };
    const recall = await notes.run({ action: "recall", query: "tea" }, ctx);
    expect(recall.rows.map((r: Result) => r.text)).toEqual([
      "Favourite tea is masala chai",
      "[private row]",
      "milk, bread",
    ]);
    expect(JSON.stringify(recall)).not.toMatch(/diabetes/);
    const list = await notes.run({ action: "note_list" }, ctx);
    expect(list.notes.map((n: Result) => n.id)).toEqual(["n1"]);
    const k2 = fakeKernel({ "memory.add": () => ({ ok: true, backend: "none" }) });
    const notReady = await notes.run(
      { action: "remember", text: "Meeting moved to Friday" },
      { deps: { kernelMethod: k2.kernelMethod, vault: null } },
    );
    expect(notReady).toMatchObject({ ok: false, notReady: true });
  });

  it("reads the same personal-sensitivity table as the memory engine", () => {
    const { personalSensitivity } = require_(
      "../../tools/productivity/notes-memory/lib/sensitivity.cjs",
    );
    for (const line of [
      "I have diabetes",
      "my salary is 40k",
      "I pray at the temple every day",
      "Remember my aadhaar number",
      "buy milk tomorrow",
      "the meeting is at 5",
    ]) {
      expect(personalSensitivity(line).sensitive, line).toBe(
        classifyPersonalSensitivity(line).sensitivity === "sensitive",
      );
    }
  });
});

describe("Language Studio", () => {
  const studio = kit("tools/productivity/language-studio");
  const lib = require_("../../tools/productivity/language-studio/lib/language.cjs");

  it("keeps sensitive text on this PC and passes the kernel's refusal on", async () => {
    const sent: Result[] = [];
    const kernelMethod = async (name: string, args: Result) => {
      if (name === "privacy.classify")
        return { level: /aadhaar/i.test(String(args.text)) ? "sensitive" : "public" };
      sent.push(args);
      if (args.privacy === "private")
        return {
          ok: false,
          error: "Private routing keeps the prompt on this PC, and no local model is ready.",
        };
      return { ok: true, text: "Short version.", modelId: "local-1" };
    };
    const ok = await studio.run(
      { action: "summarize", text: "A long public text." },
      { deps: { kernelMethod } },
    );
    expect(ok).toMatchObject({ ok: true, answer: "Short version.", modelId: "local-1" });
    expect(sent[0]).toMatchObject({ purpose: "tool", privacy: "standard" });
    expect(sent[0]!.explicitPaid).toBeUndefined();
    const refused = await studio.run(
      { action: "translate", text: "My aadhaar is 1234 5678 9012", to: "hi" },
      { deps: { kernelMethod } },
    );
    expect(refused).toMatchObject({
      ok: false,
      error: "Private routing keeps the prompt on this PC, and no local model is ready.",
    });
    expect(sent[1]!.privacy).toBe("private");
  });

  it("drafts mail without any way to send it, and refuses header injection", async () => {
    const save = await studio.run(
      {
        action: "save_eml",
        to: "a@example.com",
        subject: "Leave on Monday",
        body: "Hello,\nI need a day off.",
      },
      { root: tmp, folders: { workspace: tmp, read: [], write: [], readOnly: [] } },
    );
    expect(save).toMatchObject({ ok: true, sent: false });
    const eml = fs.readFileSync(save.file, "utf8");
    expect(eml).toContain("Subject: Leave on Monday\r\n");
    expect(eml).toContain("X-Unsent: 1\r\n");
    const injected = await studio.run(
      { action: "save_eml", subject: "Hi\r\nBcc: x@evil.example", body: "x" },
      { root: tmp, folders: { workspace: tmp, read: [], write: [], readOnly: [] } },
    );
    expect(injected).toMatchObject({ ok: false, error: "Subject must be one line." });
    expect(() => lib.headerSafe("a\nb", "To")).toThrow(/one line/);
    const opened: string[] = [];
    const mail = await studio.run(
      { action: "open_mail", to: "a@example.com", subject: "Hi", body: "Body" },
      { deps: { openExternal: async (u: string) => opened.push(u) } },
    );
    expect(mail).toMatchObject({ ok: true, sent: false });
    expect(opened).toEqual(["mailto:a%40example.com?subject=Hi&body=Body"]);
    const source = fs.readFileSync(
      path.join(ROOT, "tools/productivity/language-studio/lib/language.cjs"),
      "utf8",
    );
    expect(source).not.toMatch(/smtp|nodemailer|sendMail/i);
  });

  it("lists word changes and detects Hinglish offline", async () => {
    expect(lib.wordDiff("I has a apple", "I have an apple").changes).toEqual([
      { from: "has a", to: "have an" },
    ]);
    const lang = await studio.run({ action: "detect_language", text: "kal mujhe yaad dilana" });
    expect(lang.ok).toBe(true);
    expect(String(lang.answer)).toMatch(/Hinglish/);
  });
});

describe("Timers & Alarms", () => {
  const timersLib = require_("../../tools/time/timers/lib/timers.cjs");
  const { createJobs } = require_("../../electron/toolkit-jobs.cjs");

  /** A fake clock whose setTimeout fires when `advance` passes its time. */
  function fakeClock(start = Date.parse("2026-12-20T09:00:00")) {
    const clock = { t: start, seq: 0, due: new Map<number, { at: number; fn: () => unknown }>() };
    return {
      now: () => clock.t,
      setTimeout: (fn: () => unknown, ms: number) => {
        clock.seq += 1;
        clock.due.set(clock.seq, { at: clock.t + ms, fn });
        return clock.seq;
      },
      clearTimeout: (id: number) => clock.due.delete(id),
      async advance(ms: number) {
        const end = clock.t + ms;
        for (;;) {
          const next = [...clock.due.entries()].sort((a, b) => a[1].at - b[1].at)[0];
          if (!next || next[1].at > end) break;
          clock.due.delete(next[0]);
          clock.t = next[1].at;
          await next[1].fn();
        }
        clock.t = end;
      },
      pending: () => clock.due.size,
    };
  }

  it("runs a timer to its notification, and Stop everything ends every timer, stopwatch and pomodoro", async () => {
    const clock = fakeClock();
    let halted = false;
    const jobs = createJobs({ isHalted: () => halted, now: clock.now });
    const shown: string[] = [];
    const api = timersLib.create(
      { ...clock, jobs, notify: async (t: string, b: string) => shown.push(`${t}: ${b}`) },
      timersLib.createState(),
    );
    const t = await api.timer({ minutes: 1, label: "Tea" });
    expect(t).toMatchObject({ ok: true, label: "Tea" });
    expect(jobs.list().map((j: Result) => j.kind)).toEqual(["timer"]);
    await clock.advance(60_000);
    expect(shown).toEqual(["Timer done: Tea (1 min)"]);
    expect(jobs.list()).toEqual([]);
    await api.timer({ seconds: 30 });
    await api.pomodoro({ work: 25, rest: 5, cycles: 2 });
    api.stopwatch({ op: "start" });
    expect(jobs.list()).toHaveLength(3);
    expect(jobs.stopAll("halted")).toBe(3);
    expect(api.timers().timers).toEqual([]);
    expect(clock.pending()).toBe(0);
    halted = true;
    const refused = await api.timer({ minutes: 5 });
    expect(refused.ok).toBe(false);
    expect(refused.error).toMatch(/Stop everything/);
  });

  it("runs pomodoro phases and speaks only in Auto mode", async () => {
    const clock = fakeClock();
    const spoken: string[] = [];
    let mode = "chat";
    const api = timersLib.create(
      {
        ...clock,
        jobs: createJobs({ now: clock.now }),
        notify: async () => true,
        voiceMode: () => mode,
        speak: async (line: string) => spoken.push(line),
      },
      timersLib.createState(),
    );
    await api.pomodoro({ work: 1, rest: 1, cycles: 2 });
    await clock.advance(60_000);
    expect(spoken).toEqual([]); // Chat mode never speaks.
    mode = "auto";
    await clock.advance(60_000);
    expect(spoken).toEqual(["Back to focus. Block 2 of 2: 1 min."]);
    await clock.advance(60_000);
    expect(spoken.at(-1)).toMatch(/^Pomodoro complete/);
    expect(api.timers().timers).toEqual([]);
  });

  it("persists alarms in the reminder store and rolls a weekday alarm past the weekend", async () => {
    const clock = fakeClock(Date.parse("2026-12-18T09:00:00")); // a Friday
    const ctx = { root: tmp, folders: { workspace: tmp, read: [], write: [], readOnly: [] } };
    const deps = { ...clock, root: tmp, toolCtx: ctx };
    const api = timersLib.create(deps, timersLib.createState());
    const set = api.alarm({ at: "07:00", label: "Wake up", repeat: "weekdays" });
    expect(set).toMatchObject({ ok: true, repeat: "weekdays" });
    // The first ring of a weekday alarm set on a Friday morning is Monday, not Saturday.
    expect(new Date(set.at).getDate()).toBe(21);
    const reminders = require_("../../electron/reminder-engine.cjs");
    const stored = reminders.load(tmp);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      kind: "alarm",
      label: "Wake up",
      repeat: "weekdays",
      done: false,
    });
    // A fresh process (after a restart) sees the same alarm.
    const again = timersLib.create({ ...clock, root: tmp, toolCtx: ctx }, timersLib.createState());
    expect(again.alarms().alarms.map((a: Result) => a.label)).toEqual(["Wake up"]);
    expect(
      new Date(timersLib.nextRepeat(Date.parse("2026-12-18T07:00:00"), "weekdays")).getDay(),
    ).toBe(1);
    expect(api.alarm({ at: "yesterday" }).ok).toBe(false);
    for (const [said, hour, minute] of [
      ["7:00 am", 7, 0],
      ["7.30 pm", 19, 30],
      ["18:45", 18, 45],
    ] as const) {
      const at = new Date(timersLib.parseAt(said, clock.now()));
      expect([at.getHours(), at.getMinutes()], said).toEqual([hour, minute]);
      expect(at.getTime(), said).toBeGreaterThan(clock.now());
    }
    for (const bad of ["5", "sample 2", "every day at 7 am"])
      expect(timersLib.parseAt(bad, clock.now()), bad).toBeNull();
    const removed = api.remove_alarm({ id: set.id });
    expect(removed.ok).toBe(true);
    expect(again.alarms().alarms).toEqual([]);
  });

  it("stops the one timer or alarm without an id, and asks which when there are more", async () => {
    const clock = fakeClock(Date.parse("2026-12-18T09:00:00"));
    const ctx = { root: tmp, folders: { workspace: tmp, read: [], write: [], readOnly: [] } };
    const api = timersLib.create({ ...clock, root: tmp, toolCtx: ctx }, timersLib.createState());
    expect(api.cancel({})).toMatchObject({ ok: false, error: "No timer is running." });
    expect(api.remove_alarm({})).toMatchObject({ ok: false, error: "No alarm is set." });
    await api.timer({ minutes: 5, label: "Tea" });
    const rice = await api.timer({ minutes: 9, label: "Rice" });
    const which = api.cancel({});
    expect(which).toMatchObject({ ok: false, error: expect.stringMatching(/Tea.*Rice/) });
    expect(which.timers).toHaveLength(2);
    expect(api.cancel({ id: rice.id }).ok).toBe(true);
    expect(api.cancel({})).toMatchObject({ ok: true, answer: "Cancelled Tea." });
    api.alarm({ at: "07:00", label: "Wake up" });
    api.alarm({ at: "08:00", label: "Walk" });
    expect(api.remove_alarm({})).toMatchObject({ error: expect.stringContaining("Walk (") });
    expect(api.remove_alarm({ id: api.alarms().alarms[0].id }).ok).toBe(true);
    expect(api.remove_alarm({}).answer).toBe("Alarm removed: Walk.");
  });
});

describe("Math, Units & Currency", () => {
  const math = kit("tools/math/math-units");
  const { evaluate } = require_("../../tools/math/math-units/lib/expr.cjs");

  it("evaluates its own grammar and refuses every other name", async () => {
    expect(evaluate("2*(3+4)^2 - sqrt(16)")).toBe(94);
    expect(evaluate("2^3^2")).toBe(512);
    expect(evaluate("-2^2")).toBe(-4);
    expect(evaluate("50% * 80")).toBe(40);
    expect(evaluate("10 % 4")).toBe(2);
    expect(evaluate("max(1, 7, 3) + min(4, 2)")).toBe(9);
    expect(evaluate("round(pi * 100)")).toBe(314);
    for (const bad of [
      "constructor",
      "process.exit(1)",
      "this",
      "require('fs')",
      "a=1",
      "1/0",
      "sqrt(-1)",
      "(1+2",
      "2 3",
      "sin()",
    ])
      expect(() => evaluate(bad), bad).toThrow();
    const source = fs.readFileSync(path.join(ROOT, "tools/math/math-units/lib/expr.cjs"), "utf8");
    expect(source).not.toMatch(/\beval\s*\(|new Function|Function\(/);
    expect(() => evaluate("sin()")).toThrow(/empty/);
    expect(await math.run({ action: "evaluate", expression: "constructor" })).toMatchObject({
      ok: false,
    });
  });

  it("does statistics, regression, linear systems, factors and finance offline", async () => {
    const s = await math.run({ action: "stats", numbers: [4, 8, 15, 16, 23, 42] });
    expect(s).toMatchObject({
      count: 6,
      mean: 18,
      median: 15.5,
      q1: 9.75,
      q3: 21.25,
      min: 4,
      max: 42,
    });
    expect(s.stdev).toBeCloseTo(13.4907, 4);
    const r = await math.run({ action: "regression", x: [1, 2, 3], y: [2, 4, 6] });
    expect(r).toMatchObject({ slope: 2, intercept: 0, r2: 1 });
    expect(
      await math.run({
        action: "solve_linear",
        a: [
          [2, 1],
          [1, -1],
        ],
        b: [5, 1],
      }),
    ).toMatchObject({
      solution: [2, 1],
    });
    expect(
      await math.run({
        action: "solve_linear",
        a: [
          [1, 2],
          [2, 4],
        ],
        b: [1, 2],
      }),
    ).toMatchObject({
      ok: false,
      singular: true,
    });
    expect(
      await math.run({
        action: "matrix",
        op: "inverse",
        a: [
          [4, 7],
          [2, 6],
        ],
      }),
    ).toMatchObject({
      result: [
        [0.6, -0.7],
        [-0.2, 0.4],
      ],
    });
    expect(await math.run({ action: "factor", n: 360 })).toMatchObject({
      answer: "360 = 2^3 × 3^2 × 5.",
    });
    expect(await math.run({ action: "gcd_lcm", numbers: [12, 18, 30] })).toMatchObject({
      gcd: 6,
      lcm: 180,
    });
    expect(await math.run({ action: "percent_change", from: 80, to: 100 })).toMatchObject({
      percent: 25,
    });
    const emi = await math.run({ action: "emi", principal: 500000, ratePct: 9, months: 60 });
    expect(emi.ok).toBe(true);
    expect(emi.answer).toMatch(/10,379/);
    const sip = await math.run({ action: "sip", monthly: 5000, ratePct: 12, years: 10 });
    expect(sip.answer).toMatch(/11,61,695/);
  });

  it("converts data sizes, lakh and crore, Indian weights and land, and names the units it knows", async () => {
    const convert = (value: number, from: string, to: string) =>
      math.run({ action: "convert", value, from, to });
    expect(await convert(2, "GB", "MB")).toMatchObject({ ok: true, result: 2000 });
    expect(await convert(1, "GiB", "MiB")).toMatchObject({ ok: true, result: 1024 });
    expect((await convert(5, "lakh", "crore")).answer).toBe("5 lakh = 0.05 crore.");
    expect((await convert(1, "tola", "g")).result).toBeCloseTo(11.6638, 4);
    expect((await convert(200, "gaj", "sq ft")).result).toBe(1800);
    expect((await convert(5, "gaj", "m")).result).toBe(4.572);
    expect((await convert(90, "minutes", "hours")).result).toBe(1.5);
    const bigha = await convert(1, "bigha", "acre");
    expect(bigha.result).toBe(0.625);
    expect(bigha.note).toMatch(/differs by state/);
    expect((await convert(3, "tola", "km")).error).toMatch(/do not measure the same thing/);
    for (const [from, to] of [
      ["foo", "km"],
      ["tola", "foo"],
    ])
      expect((await convert(3, from!, to!)).error).toMatch(/Units I know: .*tola.*crore/);
  });

  it("converts units through the ops-convert skill and currency from a Frankfurter fixture", async () => {
    const km = await math.run({ action: "convert", value: 5, from: "km", to: "mi" });
    expect(km.answer).toBe("5 km = 3.106856 mi.");
    const { runtime, calls, state } = fakeRuntime([
      ["/v2/rate/USD/INR", fixture("frankfurter-rate.json")],
      ["/v2/rates?base=USD", fixture("frankfurter-rates.json")],
    ]);
    const ctx = ctxFor(runtime);
    const money = await math.run({ action: "currency", amount: 100, from: "usd", to: "inr" }, ctx);
    expect(money).toMatchObject({
      ok: true,
      rate: 92.23,
      result: 9223,
      date: "2026-12-18",
      cached: false,
    });
    expect(calls[0]!.url).toBe("https://api.frankfurter.dev/v2/rate/USD/INR");
    state.offline = true;
    const cached = await math.run({ action: "currency", amount: 1, from: "USD", to: "INR" }, ctx);
    expect(cached).toMatchObject({ ok: true, cached: true });
    state.offline = false;
    const rates = await math.run({ action: "rates", base: "USD", symbols: ["EUR", "INR"] }, ctx);
    expect(rates.rates).toEqual({ EUR: 0.93377, INR: 92.23 });
    expect(calls.at(-1)!.url).toBe("https://api.frankfurter.dev/v2/rates?base=USD&quotes=EUR,INR");
    expect(
      await math.run({ action: "currency", amount: 1, from: "US", to: "INR" }, ctx),
    ).toMatchObject({ ok: false });
  });
});

describe("Text Toolkit and calendars", () => {
  const text = kit("tools/text/text-toolkit");
  const reminders = kit("tools/time/reminders");

  it("sees a moved and a repeated line, with line numbers", async () => {
    const moved = await text.run({ action: "diff", left: "a\nb", right: "b\na" });
    expect(moved).toMatchObject({ identical: false, added: ["a"], removed: ["a"], same: 1 });
    const repeated = await text.run({ action: "diff", left: "a\nb\na\nc", right: "a\nb\nc" });
    expect(repeated.changes).toEqual([{ op: "remove", line: 3, text: "a" }]);
    expect(await text.run({ action: "diff", left: "x\r\ny", right: "x\ny" })).toMatchObject({
      identical: true,
      changes: [],
    });
    const long = (word: string) => Array.from({ length: 5000 }, (_, i) => `${word}${i}`).join("\n");
    const big = await text.run({ action: "diff", left: long("a"), right: long("b") });
    expect(big).toMatchObject({ ok: true, same: 0 });
    expect(big.note).toMatch(/too long/);
  });

  it("counts words and writes slugs in Hindi", async () => {
    const counted = await text.run({
      action: "count",
      kind: "frequency",
      text: "नमस्ते दुनिया नमस्ते, it's café a 5",
    });
    expect(counted.unique).toBe(4);
    expect(counted.ranked[0]).toEqual({ word: "नमस्ते", count: 2 });
    expect((await text.run({ action: "slug", text: "नमस्ते राम, Café 5!" })).slug).toBe(
      "namaste-raam-cafe-5",
    );
    expect((await text.run({ action: "slug", text: "你好" })).ok).toBe(false);
  });

  it("reads folded lines, times, zones and the repeat rule of an .ics file", async () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "SUMMARY:Long title that is",
      "  folded\\, really",
      "DTSTART;TZID=Asia/Kolkata:20260906T090000",
      "DTEND;TZID=Asia/Kolkata:20260906T100000",
      "RRULE:FREQ=WEEKLY;BYDAY=MO",
      "BEGIN:VALARM",
      "SUMMARY:not this one",
      "END:VALARM",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:Holiday",
      "DTSTART;VALUE=DATE:20260815",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "SUMMARY:Call",
      "DTSTART:20260906T090000Z",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");
    const out = await reminders.run({ action: "read_ics", text: ics });
    expect(out.count).toBe(3);
    expect(out.events[0]).toEqual({
      summary: "Long title that is folded, really",
      start: "2026-09-06T09:00:00",
      end: "2026-09-06T10:00:00",
      location: "",
      timezone: "Asia/Kolkata",
      repeats: "FREQ=WEEKLY;BYDAY=MO",
    });
    expect(out.events[1]).toMatchObject({ start: "2026-08-15", allDay: true });
    expect(out.events[2]).toMatchObject({ start: "2026-09-06T09:00:00Z" });
  });
});
