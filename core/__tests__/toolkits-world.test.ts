// Holidays, Alerts & Earthquakes, Maps & Routes, Space and Food Facts. Every network answer comes from a saved fixture
// through a fake fetch, the clock is fixed (25 December 2026, 19:00 in India), and the waits between two requests to one
// service are recorded, never slept. The holiday maths itself is pinned in kernel/tests/test_toolkit_py_holidays.py.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const FIX = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures/toolkits/world-services.json"), "utf8"),
);
// Toolkit answers are loose JSON objects; the assertions below pin their shape.
type Any = any;
const runtimeModule = require_("../../electron/toolkit-runtime.cjs");
const { createGate, politely, USER_AGENT } = require_(
  "../../tools/knowledge/knowledge/lib/polite.cjs",
);
const geo = require_("../../tools/knowledge/knowledge/lib/geo.cjs");

const KITS: Record<string, string[]> = {
  "tools/time/holidays": [
    "list",
    "next",
    "is_holiday",
    "long_weekends",
    "market_holidays",
    "workdays_between",
    "add_workdays",
    "countries",
  ],
  "tools/knowledge/alerts": [
    "earthquakes_near",
    "earthquakes_recent",
    "india_warnings",
    "global_disasters",
    "natural_events",
  ],
  "tools/knowledge/maps-routes": [
    "find",
    "reverse",
    "route",
    "distance_straight",
    "travel_compare",
    "open_map",
  ],
  "tools/knowledge/space": ["launches", "asteroids", "solar_weather", "moon_phase"],
  "tools/knowledge/food-facts": ["by_barcode", "compare", "search_category", "allergens"],
};

const NOW = Date.parse("2026-12-25T13:30:00Z");
let tmp = "";
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "friday-kits-world-"));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

type Route = [string, unknown, number?];

/** One toolkit on fakes: `routes` answer by the first URL part that matches; `state.offline` cuts the network. */
function world(id: string, routes: Route[], settings: Record<string, string> = {}) {
  // Each has its own workspace, so none answers from another's cache.
  const root = fs.mkdtempSync(path.join(tmp, "ws-"));
  const calls: string[] = [];
  const agents = new Set<string>();
  const waits: number[] = [];
  const state = { offline: false, now: NOW };
  const runtime = runtimeModule.createRuntime({
    now: () => state.now,
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetch: async (url: string, init: { headers?: Record<string, string> }) => {
      calls.push(String(url));
      agents.add(String(init.headers?.["user-agent"]));
      if (state.offline) throw new Error("getaddrinfo ENOTFOUND");
      const hit = routes.find(([part]) => String(url).includes(part));
      if (!hit) return new Response("not found", { status: 404 });
      const body = typeof hit[1] === "string" ? hit[1] : JSON.stringify(hit[1]);
      return new Response(body, { status: hit[2] ?? 200 });
    },
  });
  const gate = createGate({
    now: () => state.now,
    sleep: async (ms: number) => {
      waits.push(ms);
      state.now += ms;
    },
  });
  const opened: string[] = [];
  const deps: Any = {
    runtime,
    gate,
    now: () => state.now,
    openExternal: async (url: string) => void opened.push(url),
    settings: { get: async (key: string) => ({ timeZone: "Asia/Kolkata", ...settings })[key] },
  };
  const kit = require_(path.join(ROOT, id, "index.cjs"));
  const run = (action: string, params: Record<string, unknown> = {}): Promise<Any> =>
    kit.run(
      { action, ...params },
      { root, folders: { workspace: root, read: [], write: [], readOnly: [] }, deps },
    );
  return { run, calls, agents, waits, state, opened, deps };
}

const manifest = (id: string): Any =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "tool.json"), "utf8"));

describe("manifests", () => {
  it("ship every action with honest tiers, phrases in three languages and strict inputs", () => {
    for (const [id, names] of Object.entries(KITS)) {
      const m = manifest(id);
      expect(Object.keys(m.actions).sort(), id).toEqual([...names].sort());
      expect(require_(path.join(ROOT, id, "index.cjs")).actions.sort(), id).toEqual(
        [...names].sort(),
      );
      for (const [name, action] of Object.entries<Any>(m.actions)) {
        const where = `${id}#${name}`;
        const asks = where === "tools/knowledge/maps-routes#open_map";
        expect(action.risk, where).toBe(asks ? "write" : "safe");
        expect(action.default, where).toBe(asks ? "ask" : "on");
        expect(
          action.phrases.some((text: string) => /[\u0900-\u097f]/.test(text)),
          where,
        ).toBe(true);
        expect(
          action.phrases.some((text: string) => !/[\u0900-\u097f]/.test(text)),
          where,
        ).toBe(true);
        expect(action.phrases.length, where).toBeGreaterThanOrEqual(3);
        for (const text of action.phrases)
          for (const [, param] of text.matchAll(/\{(\w+)\}/g))
            expect(action.params.properties, `${where} {${param}}`).toHaveProperty(param);
      }
    }
    expect(manifest("tools/time/holidays").requires.python).toEqual(["holidays"]);
    // What works without the internet does not claim to need it.
    expect(manifest("tools/knowledge/space").actions.moon_phase.network).toBeFalsy();
    for (const action of Object.values<Any>(manifest("tools/time/holidays").actions))
      expect(action.network).toBeFalsy();
  });

  it("refuses an unknown action by name", async () => {
    for (const id of Object.keys(KITS)) {
      const { run } = world(id, []);
      expect(await run("nope")).toMatchObject({ ok: false });
      expect((await run("nope")).error).toMatch(/Unknown action "nope"/);
    }
  });
});

describe("polite requests", () => {
  const net = (answers: Any[]) => {
    const asked: Any[] = [];
    return {
      asked,
      getJson: async (url: string, options: Any) => {
        asked.push({ url, options });
        return answers.shift() ?? { ok: true, body: {}, status: 200 };
      },
    };
  };
  const clock = () => {
    const waits: number[] = [];
    const state = { t: 1_000_000 };
    const gate = createGate({
      now: () => state.t,
      sleep: async (ms: number) => {
        waits.push(ms);
        state.t += ms;
      },
    });
    return { gate, waits, state };
  };

  it("keeps the gap of a host even when two requests start together, and counts no cached answer", async () => {
    const { gate, waits } = clock();
    const fake = net([{ ok: true, body: 1, cached: true }]);
    const polite = politely(fake, { gate });
    await polite.getJson("https://nominatim.openstreetmap.org/a");
    await Promise.all([
      polite.getJson("https://nominatim.openstreetmap.org/b"),
      polite.getJson("https://nominatim.openstreetmap.org/c"),
    ]);
    expect(waits).toEqual([1100]);
    expect(fake.asked[0].options.headers["user-agent"]).toBe(USER_AGENT);
    expect(USER_AGENT).toMatch(/^FRIDAY-desktop\//);
    expect(USER_AGENT).not.toContain("@");
  });

  it("stops at the hourly budget of a service and says when to come back", async () => {
    const { gate, state } = clock();
    const fake = net([]);
    const polite = politely(fake, { gate });
    for (let i = 0; i < 14; i += 1)
      expect((await polite.getJson(`https://ll.thespacedevs.com/${i}`)).ok).toBe(true);
    const refused = await polite.getJson("https://ll.thespacedevs.com/x");
    expect(refused).toMatchObject({ ok: false, rateLimited: true });
    expect(refused.error).toMatch(/14 requests in an hour.*60 minutes/);
    expect(fake.asked).toHaveLength(14);
    state.t += 3_600_000;
    expect((await polite.getJson("https://ll.thespacedevs.com/x")).ok).toBe(true);
  });

  it("pauses after a refusal, longer each time, and offers the last good answer as an old copy", async () => {
    const { gate, state } = clock();
    const fake = net([
      { ok: true, body: "good", status: 200 },
      { ok: false, status: 429, error: "slow down" },
      { ok: false, status: 429, error: "slow down" },
    ]);
    const polite = politely(fake, { gate });
    const url = "https://earthquake.usgs.gov/q";
    await polite.getJson(url);
    expect(await polite.getJson(url)).toMatchObject({ ok: true, body: "good", stale: true });
    // Paused: nothing goes out, and a request never seen before is refused plainly.
    const other = await polite.getJson("https://earthquake.usgs.gov/other");
    expect(other.error).toMatch(/asked for a pause/);
    expect(fake.asked).toHaveLength(2);
    state.t += 61_000;
    await polite.getJson("https://earthquake.usgs.gov/other");
    state.t += 61_000;
    expect((await polite.getJson("https://earthquake.usgs.gov/other")).error).toMatch(/pause/);
    expect(fake.asked).toHaveLength(3);
  });

  it("pauses only the refused part of a host when the part has its own lane", async () => {
    const { gate } = clock();
    const polite = politely(net([{ ok: false, status: 503, error: "busy" }]), { gate });
    await polite.getJson("https://world.openfoodfacts.org/search", { lane: "search" });
    expect((await polite.getJson("https://world.openfoodfacts.org/product")).ok).toBe(true);
  });
});

describe("geo", () => {
  it("reads coordinates, measures and points the right way", () => {
    expect(geo.coordsIn("26.91, 75.79")).toEqual({ lat: 26.91, lon: 75.79 });
    expect(geo.coordsIn("33.9 S 151.2 E")).toEqual({ lat: -33.9, lon: 151.2 });
    expect(geo.coordsIn("302001")).toBeNull();
    expect(geo.coordsIn("95, 10")).toBeNull();
    const km = geo.haversineKm({ lat: 51.5074, lon: -0.1278 }, { lat: 48.8566, lon: 2.3522 });
    expect(km).toBeGreaterThan(342);
    expect(km).toBeLessThan(345);
    expect(geo.bearing({ lat: 0, lon: 0 }, { lat: 0, lon: 5 })).toEqual({
      degrees: 90,
      words: "east",
    });
    // Across the date line the short way is measured.
    expect(geo.haversineKm({ lat: 0, lon: 179.5 }, { lat: 0, lon: -179.5 })).toBeLessThan(112);
  });

  it("cleans service text to one line without control or direction characters", () => {
    expect(geo.clean("a\n\u202Eb\u0007  c")).toBe("a b c");
    expect(geo.clean("x".repeat(400), 10)).toHaveLength(10);
  });
});

describe("Holidays", () => {
  it("hands the helper the owner's day and home city, and keeps runtime keys out", async () => {
    const seen: Any[] = [];
    const kit = require_(path.join(ROOT, "tools/time/holidays/index.cjs"));
    const answer = await kit.run(
      { action: "next", count: 2, probe: true, root: tmp },
      {
        deps: {
          // 20:00 UTC on the 25th is already the 26th in India.
          now: () => Date.parse("2026-12-25T20:00:00Z"),
          settings: {
            get: (key: string) => ({ homeCity: "Jaipur", timeZone: "Asia/Kolkata" })[key],
          },
          runtime: {
            runPython: async (script: string, payload: Any) => {
              seen.push({ script, payload });
              return { ok: true, answer: "x" };
            },
          },
        },
      },
    );
    expect(answer).toMatchObject({ ok: true, answer: "x" });
    expect(answer.attribution).toMatch(/holidays package/);
    expect(path.basename(seen[0].script)).toBe("holidays_tool.py");
    expect(seen[0].payload).toEqual({ op: "next", count: 2, today: "2026-12-26", home: "Jaipur" });
  });

  // The same managed Python the runtime runs helpers with (the kernel's environment); without it this test skips.
  const pythonExe = (): string | null => {
    try {
      return require_("../../electron/python.cjs").resolveManagedPython(ROOT).exe || null;
    } catch {
      return null;
    }
  };
  it.skipIf(!pythonExe())(
    "runs the real helper: a full answer, or a plain word on the missing package",
    async () => {
      const kit = require_(path.join(ROOT, "tools/time/holidays/index.cjs"));
      const answer = await kit.run(
        { action: "is_holiday", date: "2027-01-26" },
        { deps: { runtime: runtimeModule, now: () => NOW, settings: { get: () => null } } },
      );
      if (answer.ok) expect(answer).toMatchObject({ holiday: true, date: "2027-01-26" });
      else {
        expect(answer).toMatchObject({ needsPython: true, missingPackage: "holidays" });
        expect(answer.error).toMatch(/Run Setup, or repair Python in Doctor/);
      }
    },
    60_000,
  );
});

describe("Alerts & Earthquakes", () => {
  const ID = "tools/knowledge/alerts";
  const JAIPUR: Route = ["nominatim.openstreetmap.org/search", FIX.jaipur];
  /** A square area around Jaipur, and one far from it, as SACHET draws them. */
  const area = (lat: number, lon: number) =>
    `<alert><polygon>${lat - 1},${lon - 1} ${lat - 1},${lon + 1} ${lat + 1},${lon + 1} ${lat + 1},${lon - 1}</polygon></alert>`;

  it("lists earthquakes near the home city with distance, direction and local time", async () => {
    const { run, calls } = world(ID, [JAIPUR, ["earthquake.usgs.gov", FIX.usgs]], {
      homeCity: "Jaipur",
    });
    const answer = await run("earthquakes_near");
    expect(answer).toMatchObject({ ok: true, count: 2, radiusKm: 500, days: 30, minMagnitude: 3 });
    expect(answer.earthquakes[0]).toMatchObject({
      magnitude: 5,
      place: "17 km NNE of Dharamsala, India",
      when: "Thu 24 Dec 2026 21:53",
      depthKm: 10,
      direction: "north",
    });
    expect(answer.earthquakes[0].distanceKm).toBeGreaterThan(600);
    expect(answer.answer).toMatch(/km north of Jaipur/);
    expect(answer.notice).toMatch(/not a replacement for official warnings/);
    const asked = new URL(calls.find((url) => url.includes("usgs"))!);
    expect(asked.searchParams.get("starttime")).toBe("2026-11-25T13:30:00");
    expect(asked.searchParams.get("maxradiuskm")).toBe("500");
  });

  it("asks for a place when none is known, and takes a whole country as an area", async () => {
    const none = world(ID, []);
    expect(await none.run("earthquakes_near")).toMatchObject({ ok: false, needsPlace: true });
    expect(none.calls).toEqual([]);
    const india = world(ID, [["earthquake.usgs.gov", FIX.usgs]]);
    const answer = await india.run("earthquakes_near", { place: "भारत" });
    expect(answer).toMatchObject({ ok: true, area: "india", days: 30 });
    expect(india.calls).toHaveLength(1);
    expect(india.calls[0]).toContain("minlatitude=6");
  });

  it("answers an empty list honestly and points to the tsunami centres for a sea quake", async () => {
    const empty = world(ID, [["earthquake.usgs.gov", { features: [] }]]);
    expect((await empty.run("earthquakes_recent")).answer).toBe(
      "USGS lists no earthquake of magnitude 4.5 or more worldwide in the last 1 day.",
    );
    const sea = world(ID, [["earthquake.usgs.gov", FIX.usgsWorld]]);
    const answer = await sea.run("earthquakes_recent", { sort: "strongest", days: 7 });
    expect(sea.calls[0]).toContain("orderby=magnitude");
    expect(answer.earthquakes[0].tsunamiPossible).toBe(true);
    expect(answer.answer).toMatch(/tsunami\.gov or INCOIS/);
    const odd = world(ID, [["earthquake.usgs.gov", "<html>sorry</html>"]]);
    expect(await odd.run("earthquakes_recent")).toMatchObject({ ok: false });
  });

  it("keeps only the warnings in force for the state, and tells which cover the place", async () => {
    const { run, calls } = world(
      ID,
      [
        JAIPUR,
        ["FetchAllAlertDetails", FIX.sachet],
        ["FetchPolygonXMLFile?identifier=1798030738276011", area(26.9, 75.8)],
        ["FetchPolygonXMLFile?identifier=1798202055911028", area(28, 73.3)],
      ],
      { homeCity: "Jaipur" },
    );
    const answer = await run("india_warnings");
    // The hail warning ended half an hour ago; the fog of Uttar Pradesh is another state.
    expect(answer).toMatchObject({ ok: true, count: 2, total: 3, state: "Rajasthan" });
    expect(answer.warnings.map((row: Any) => [row.hazard, row.covers])).toEqual([
      ["Heavy Rain", true],
      ["Dense Fog", false],
    ]);
    expect(answer.warnings[0]).toMatchObject({ colour: "red", until: "Sat 26 Dec 2026 08:31" });
    expect(answer.answer).toMatch(
      /Rajasthan, where Jaipur is \(1 red, 1 yellow\)\. 1 covers Jaipur/,
    );
    expect(answer.answer).toMatch(/call 112/);
    // The drawn areas are asked once, whatever is asked again.
    const areas = () => calls.filter((url) => url.includes("Polygon")).length;
    expect(areas()).toBe(2);
    await run("india_warnings");
    expect(areas()).toBe(2);
  });

  it("knows a state in Hindi without a lookup, reads a place's own name, and stays in India", async () => {
    const state = world(ID, [["FetchAllAlertDetails", FIX.sachet]]);
    expect((await state.run("india_warnings", { place: "उत्तर प्रदेश" })).count).toBe(1);
    expect(state.calls.some((url) => url.includes("nominatim"))).toBe(false);
    expect((await state.run("india_warnings", { place: "Kerala" })).answer).toMatch(
      /lists no warning in force for Kerala/,
    );
    expect(await state.run("india_warnings", { scope: "india" })).toMatchObject({ count: 3 });
    const hindi = [
      {
        ...FIX.sachet[0],
        area_description: "Rajasthan",
        warning_message: "जयपुर में भारी बारिश की संभावना है।",
      },
    ];
    const named = world(ID, [JAIPUR, ["FetchAllAlertDetails", hindi]]);
    const answer = await named.run("india_warnings", { place: "Jaipur" });
    expect(answer.warnings[0].covers).toBe(true);
    const abroad = world(ID, [["nominatim", FIX.london]]);
    expect((await abroad.run("india_warnings", { place: "London" })).error).toMatch(
      /outside India \(United Kingdom\)/,
    );
  });

  it("falls back to the plain feed (HTML or RSS), says so, and never invents an all-clear", async () => {
    const html =
      '<dl><dd><a href="https://sachet.ndma.gov.in/x?identifier=1">Dense Fog over Jaipur &amp; Sikar</a></dd><dt><br><span class="comments">Fri, 25 Dec 2026 12:36:31 GMT</span></dt>' +
      '<dd><a href="javascript:alert(1)">Old one</a></dd><dt><br><span class="comments">Mon, 21 Dec 2026 12:36:31 GMT</span></dt></dl>';
    const routes = (feed: string): Route[] => [
      JAIPUR,
      ["FetchAllAlertDetails", "down", 500],
      ["rss_india.xml", feed],
    ];
    const answer = await world(ID, routes(html)).run("india_warnings", { place: "Jaipur" });
    expect(answer).toMatchObject({ ok: true, partial: true, count: 1 });
    expect(answer.warnings[0]).toMatchObject({
      message: "Dense Fog over Jaipur & Sikar",
      issued: "Fri 25 Dec 2026 18:06",
    });
    const rss =
      "<rss><channel><item><title><![CDATA[Heavy rain over Kochi]]></title><link>https://sachet.ndma.gov.in/y</link><pubDate>Fri, 25 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss>";
    const other = await world(ID, routes(rss)).run("india_warnings", { place: "Jaipur" });
    expect(other.answer).toMatch(/No entry names Jaipur/);
    const down = world(ID, []);
    down.state.offline = true;
    const none = await down.run("india_warnings", { scope: "india" });
    expect(none).toMatchObject({ ok: false, offline: true });
    expect(none.error).toMatch(/call 112/);
  });

  it("lists world disasters by level, kind and country", async () => {
    const { run, calls } = world(ID, [["gdacs.org", FIX.gdacs]]);
    const all = await run("global_disasters");
    expect(all).toMatchObject({ ok: true, count: 4, serious: 0 });
    expect(all.answer).toMatch(/none at orange or red level/);
    expect((await run("global_disasters", { type: "cyclone" })).disasters[0].name).toBe(
      "Tropical Cyclone ZITA-26",
    );
    expect(await run("global_disasters", { country: "Indonesia" })).toMatchObject({ count: 1 });
    expect((await run("global_disasters", { level: "red" })).answer).toBe(
      "GDACS lists no current event at red level or higher.",
    );
    // The same list answers all four.
    expect(calls).toHaveLength(1);
    const red = structuredClone(FIX.gdacs);
    red.features[3].properties.alertlevel = "Red";
    const first = await world(ID, [["gdacs.org", red]]).run("global_disasters", { limit: 1 });
    expect(first.disasters).toHaveLength(1);
    expect(first.disasters[0].level).toBe("red");
  });

  it("lists natural events with their latest position, and by distance near a place", async () => {
    const { run, calls } = world(ID, [
      ["nominatim", FIX.jaipur],
      ["eonet.gsfc.nasa.gov", FIX.eonet],
    ]);
    const all = await run("natural_events");
    expect(all.events[0]).toMatchObject({
      title: "Tropical Cyclone 08P",
      size: "35 kts",
      lat: -15.3,
      lon: -148.9,
    });
    expect((await run("natural_events", { place: "Jaipur" })).answer).toMatch(
      /no open natural event within 1500 km of Jaipur/,
    );
    await run("natural_events", { type: "volcano" });
    expect(calls.at(-1)).toContain("category=volcanoes");
  });

  it("gives the last copy when the service is down, marked as old", async () => {
    const kit = world(ID, [["gdacs.org", FIX.gdacs]]);
    await kit.run("global_disasters");
    kit.state.offline = true;
    kit.state.now += 3_600_000;
    const answer = await kit.run("global_disasters");
    expect(answer).toMatchObject({ ok: true, cached: true, stale: true });
    expect(answer.answer).toMatch(/^Old copy, the service did not answer\./);
  });

  it("reads India time and points inside a drawn area", () => {
    const { indiaTime, insideAny } = require_("../../tools/knowledge/alerts/lib/alerts.cjs");
    expect(new Date(indiaTime("Sun Dec 27 08:33:00 IST 2026")).toISOString()).toBe(
      "2026-12-27T03:03:00.000Z",
    );
    expect(indiaTime("tomorrow")).toBeNull();
    expect(insideAny(area(10, 10), { lat: 10.5, lon: 9.5 })).toBe(true);
    expect(insideAny(area(10, 10), { lat: 12, lon: 10 })).toBe(false);
    expect(insideAny("<alert/>", { lat: 10, lon: 10 })).toBeNull();
  });
});

describe("Maps & Routes", () => {
  const ID = "tools/knowledge/maps-routes";
  const JAIPUR: Route = ["q=Jaipur&", FIX.jaipur];
  const AJMER: Route = ["q=Ajmer&", FIX.ajmer];
  const CAR: Route = ["routed-car", FIX.route];

  it("finds an address, an Indian PIN code and typed coordinates", async () => {
    const { run, calls, agents, waits } = world(ID, [
      ["postalcode=302001", FIX.pin],
      ["q=Hawa+Mahal", FIX.hawaMahal],
      ["/reverse", FIX.reverse],
    ]);
    const found = await run("find", { query: "Hawa Mahal", near: "Jaipur", limit: 3 });
    expect(found.places[0]).toMatchObject({
      name: "Hawa Mahal",
      postcode: "302001",
      countryCode: "in",
    });
    expect(found.places[0].url).toMatch(/^https:\/\/www\.openstreetmap\.org\/\?mlat=26\.9239/);
    expect(found.attribution).toMatch(/OpenStreetMap contributors/);
    expect(calls[0]).toContain("q=Hawa+Mahal%2C+Jaipur");
    expect((await run("find", { query: "302 001" })).answer).toMatch(/^302001, Jaipur/);
    expect((await run("find", { query: "26.9239, 75.8267" })).answer).toMatch(/^Amer Road/);
    // One request a second to this server, with a name.
    expect(waits.every((ms) => ms === 1100)).toBe(true);
    expect(waits).toHaveLength(2);
    expect([...agents]).toEqual([USER_AGENT]);
  });

  it("says when nothing is found, and when a point is at sea", async () => {
    const { run } = world(ID, [
      ["/search", []],
      ["/reverse", FIX.reverseSea],
    ]);
    expect(await run("find", { query: "qwertyland" })).toMatchObject({ ok: true, count: 0 });
    expect((await run("reverse", { lat: 0, lon: -30 })).answer).toMatch(/at sea or unmapped/);
    expect(await run("reverse", { lat: 91, lon: 0 })).toMatchObject({ ok: false });
    expect((await run("route", { from: "26, 75", to: "qwertyland" })).error).toMatch(
      /could not find a place called "qwertyland"/,
    );
  });

  it("gives a route from home with distance, time and readable turns", async () => {
    const { run, calls } = world(ID, [JAIPUR, AJMER, CAR], { homeCity: "Jaipur" });
    const answer = await run("route", { to: "Ajmer" });
    expect(answer).toMatchObject({ ok: true, mode: "car", distanceKm: 13.8, durationMinutes: 15 });
    // The router wants longitude first.
    expect(calls.at(-1)).toContain("/75.818982,26.915458;74.639,26.4691?");
    expect(answer.steps[0]).toMatch(/^Start on Amer Road/);
    expect(answer.steps).toContain("Make a U-turn on Amer Road (350 m)");
    expect(
      answer.steps.some((step: string) => /At the roundabout take the 2nd exit/.test(step)),
    ).toBe(true);
    expect(answer.steps.at(-1)).toBe("Arrive");
    expect(answer.via[0]).toBe("Ajmer Road");
    expect(answer.notice).toMatch(/no live traffic/);
    const bike = await run("route", { to: "Ajmer", mode: "motorbike" });
    expect(bike.answer).toMatch(/by motorbike.*car roads and car times/);
  });

  it("refuses a route the server only snapped to a far road, and one it cannot make", async () => {
    const far = world(ID, [["routed-car", FIX.routeSnapped]]);
    const answer = await far.run("route", { from: "26.92, 75.82", to: "10, -60" });
    expect(answer).toMatchObject({ ok: false, noRoute: true });
    expect(answer.error).toMatch(/No road is mapped near 10, -60: the nearest is 6007 km away/);
    const none = world(ID, [
      ["routed-foot", { code: "NoRoute", message: "Impossible route" }, 400],
    ]);
    expect((await none.run("route", { from: "1, 1", to: "2, 2", mode: "foot" })).error).toBe(
      "There is no route on foot from 1, 1 to 2, 2.",
    );
  });

  it("compares the ways to travel, leaving out a walk nobody takes", async () => {
    const short = world(ID, [["routing.openstreetmap.de", FIX.routeShort]]);
    const near = await short.run("travel_compare", { from: "26.92, 75.82", to: "26.91, 75.81" });
    expect(near.ways.map((way: Any) => way.mode)).toEqual(["car", "bicycle", "foot"]);
    const far = await short.run("travel_compare", { from: "26.92, 75.82", to: "28.61, 77.21" });
    expect(far.ways.filter((way: Any) => way.skipped).map((way: Any) => way.mode)).toEqual([
      "foot",
    ]);
    expect(far.answer).toMatch(/Not given: on foot/);
  });

  it("measures a straight line without the network when both ends are coordinates", async () => {
    const { run, calls, state } = world(ID, []);
    state.offline = true;
    const answer = await run("distance_straight", {
      from: "26.9124, 75.7873",
      to: "28.6139, 77.2090",
    });
    expect(answer).toMatchObject({ ok: true, direction: "north-east" });
    expect(answer.distanceKm).toBeGreaterThan(230);
    expect(answer.distanceKm).toBeLessThan(240);
    expect(calls).toEqual([]);
  });

  it("opens only openstreetmap.org, and nothing on a dry run or a failed lookup", async () => {
    const { run, opened, deps } = world(ID, [JAIPUR, AJMER, ["/search", []]]);
    expect(await run("open_map", { place: "Jaipur", probe: true })).toMatchObject({ probe: true });
    expect(await run("open_map", { place: "qwertyland" })).toMatchObject({ ok: false });
    expect(await run("open_map")).toMatchObject({ ok: false });
    expect(opened).toEqual([]);
    expect(await run("open_map", { place: "Jaipur" })).toMatchObject({ ok: true, opened: true });
    await run("open_map", { from: "Jaipur", to: "Ajmer", mode: "foot" });
    expect(opened).toHaveLength(2);
    expect(opened.every((url) => new URL(url).origin === "https://www.openstreetmap.org")).toBe(
      true,
    );
    expect(new URL(opened[1]!).searchParams.get("engine")).toBe("fossgis_osrm_foot");
    delete deps.openExternal;
    const outside = await run("open_map", { place: "Jaipur" });
    expect(outside.error).toMatch(/only be opened from the FRIDAY desktop app/);
  });

  it("answers from its copy when offline, and says so without one", async () => {
    const kit = world(ID, [JAIPUR]);
    await kit.run("find", { query: "Jaipur" });
    kit.state.offline = true;
    expect(await kit.run("find", { query: "Jaipur" })).toMatchObject({ ok: true, cached: true });
    expect(await kit.run("find", { query: "Ajmer" })).toMatchObject({ ok: false, offline: true });
  });
});

describe("Space", () => {
  const ID = "tools/knowledge/space";

  it("lists launches still to come, as exact as the source is", async () => {
    const { run, calls } = world(ID, [["thespacedevs", FIX.launches]]);
    const answer = await run("launches");
    expect(answer.launches.map((row: Any) => row.when)).toEqual([
      "Sat 26 Dec 2026, about 17:10",
      "Sun 27 Dec 2026 00:48",
      "Jan 2027 (day not set)",
    ]);
    expect(answer.launches[1]).toMatchObject({ exact: true, status: "Go for Launch" });
    // The list is kept an hour: the service allows 15 requests in one.
    await run("launches", { count: 1 });
    expect(calls).toHaveLength(1);
    await run("launches", { search: "ISRO" });
    expect(calls[1]).toContain("search=ISRO");
  });

  it("sorts asteroid passes, estimates a size only as an estimate, and refuses a new format", async () => {
    const { run } = world(ID, [["cad.api", FIX.cad]]);
    const answer = await run("asteroids", { days: 7, maxLunar: 20 });
    expect(answer.asteroids[0]).toMatchObject({
      name: "2026 YP",
      when: "Sun 27 Dec 2026 15:35",
      moonDistances: 1.4,
      sizeMetres: { from: 3, to: 8, estimated: true },
    });
    expect(answer.answer).toMatch(/fly-bys, not impacts/);
    expect((await world(ID, [["cad.api", FIX.cadNone]]).run("asteroids")).answer).toBe(
      "No known asteroid passes within 10 moon distances in the next 7 days.",
    );
    const changed = { ...FIX.cad, signature: { version: "2.0" } };
    expect((await world(ID, [["cad.api", changed]]).run("asteroids")).error).toMatch(
      /version 2\.0/,
    );
  });

  it("tells the solar storm level and whether the aurora can reach a place", async () => {
    const routes: Route[] = [
      ["noaa-scales", FIX.scales],
      ["k-index-forecast", FIX.kp],
    ];
    const jaipur = await world(ID, [...routes, ["nominatim", FIX.jaipur]], {
      homeCity: "Jaipur",
    }).run("solar_weather");
    expect(jaipur).toMatchObject({ ok: true, kp: { value: 2.67 }, kpPeak: { value: 3.67 } });
    expect(jaipur.answer).toMatch(/quiet/);
    expect(jaipur.aurora).toMatchObject({ possible: false, kpNeeded: null });
    const north = world(ID, [...routes, ["nominatim", FIX.tromso]]);
    expect((await north.run("solar_weather", { place: "Tromso" })).aurora.possible).toBe(true);
    const storm = structuredClone(FIX.scales);
    storm["0"].G.Scale = "3";
    const loud = await world(ID, [["noaa-scales", storm]]).run("solar_weather");
    // The Kp list is missing: the level still stands and nothing is made up for the rest.
    expect(loud.answer).toMatch(/geomagnetic storm G3 \(strong\)/);
    expect(loud).toMatchObject({ kp: null, kpPeak: null });
  });

  it("works out the moon to a few minutes against published times, without the network", async () => {
    const moon = require_("../../tools/knowledge/space/lib/moon.cjs");
    const published: [number, string, string][] = [
      [0, "2024-01-02T00:00Z", "2024-01-11T11:57Z"],
      [90, "2024-01-12T00:00Z", "2024-01-18T03:53Z"],
      [180, "2024-01-12T00:00Z", "2024-01-25T17:54Z"],
      [0, "2017-08-10T00:00Z", "2017-08-21T18:30Z"],
      [0, "1999-08-01T00:00Z", "1999-08-11T11:08Z"],
      [180, "2000-01-10T00:00Z", "2000-01-21T04:40Z"],
    ];
    for (const [angle, from, at] of published)
      expect(Math.abs(moon.nextPhase(angle, Date.parse(from)) - Date.parse(at)), at).toBeLessThan(
        5 * 60_000,
      );
    const { run, state } = world(ID, []);
    state.offline = true;
    const now = await run("moon_phase");
    expect(now).toMatchObject({ name: "waning gibbous", waxing: false, paksha: "Krishna" });
    expect(now.next.find((row: Any) => row.name === "full moon").date).toBe("2027-01-22");
    // Asked for the day of a full moon, that full moon is the answer, not the one a month later.
    const day = await run("moon_phase", { date: "2027-01-22" });
    expect(day).toMatchObject({ name: "full moon", date: "2027-01-22" });
    expect(day.next[0]).toMatchObject({ name: "full moon", inDays: 0 });
    expect(await run("moon_phase", { date: "2027-02-30" })).toMatchObject({ ok: false });
  });
});

describe("Food Facts", () => {
  const ID = "tools/knowledge/food-facts";
  const NUTELLA: Route = ["3017620422003", FIX.nutella];
  const PARLE: Route = ["8901719134845", FIX.parle];

  it("checks the barcode before it asks anyone", async () => {
    const { readBarcode } = require_("../../tools/knowledge/food-facts/lib/food.cjs");
    expect(readBarcode("3017 6204 22003")).toEqual({ ok: true, code: "3017620422003" });
    expect(readBarcode("036000291452")).toEqual({ ok: true, code: "0036000291452" });
    expect(readBarcode("96385074")).toMatchObject({ ok: true });
    const { run, calls } = world(ID, []);
    expect((await run("by_barcode", { barcode: "3017620422004" })).error).toMatch(
      /not a valid barcode/,
    );
    expect(await run("by_barcode", { barcode: "Nutella" })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
  });

  it("tells the nutrition with its levels, in the old and the new answer shape", async () => {
    const answer = await world(ID, [NUTELLA]).run("by_barcode", { barcode: "3017620422003" });
    expect(answer.product).toMatchObject({
      name: "Nutella",
      nutriScore: "E",
      novaGroup: 4,
      allergens: ["milk", "nuts", "soybeans"],
      vegetarian: "vegetarian",
      per100: { energy: 539, sugars: 56.3, salt: 0.11 },
      levels: { sugars: "high", salt: "low" },
    });
    expect(answer.answer).toMatch(/sugar 56\.3 g \(high\)/);
    expect(answer.notice).toMatch(/label on the pack wins/);
    const newer = await world(ID, [["3017620422003", FIX.nutellaNew]]).run("by_barcode", {
      barcode: "3017620422003",
    });
    expect(newer.product.per100).toMatchObject({ energy: 539, sugars: 56.3 });
  });

  it("says when a product is not there or has no numbers", async () => {
    const missing = await world(ID, [["8900000000005", FIX.offMissing, 404]]).run("by_barcode", {
      barcode: "8900000000005",
    });
    expect(missing).toMatchObject({ ok: false, notFound: true });
    expect(missing.error).toMatch(/nobody has added this product/);
    const bare = { product: { code: "8900000000005", product_name: "Plain" } };
    const answer = await world(ID, [["8900000000005", bare]]).run("by_barcode", {
      barcode: "8900000000005",
    });
    expect(answer.answer).toMatch(/No nutrition numbers are entered/);
    expect(answer.answer).toMatch(/does not mean there is none/);
  });

  it("compares two products and names the wrong one of two barcodes", async () => {
    const { run } = world(ID, [NUTELLA, PARLE]);
    const answer = await run("compare", { first: "3017620422003", second: "8901719134845" });
    const row = (name: string) => answer.rows.find((entry: Any) => entry.nutrient === name);
    expect(row("sugar")).toMatchObject({ first: 56.3, better: "second" });
    expect(row("salt")).toMatchObject({ better: "first" });
    expect(row("protein")).toMatchObject({ better: "second" });
    expect(row("carbohydrates").better).toBeNull();
    expect((await run("compare", { first: "3017620422003", second: "1" })).error).toMatch(
      /^Second product:/,
    );
    expect(await run("compare", { first: "3017620422003", second: "3017620422003" })).toMatchObject(
      { ok: false },
    );
  });

  it("lists a category in the asked order, falls back to names and to the older search", async () => {
    const hit = (name: string, sugar: number | null) => ({
      code: "1",
      product_name: name,
      brands: ["xx:sun-feast"],
      nutriments: sugar == null ? {} : { sugars_100g: sugar },
    });
    const hits = { count: 967, hits: [hit("Sweet", 30), hit("Unknown", null), hit("Light", 5)] };
    const kit = world(ID, [["search.openfoodfacts.org", hits]]);
    const answer = await kit.run("search_category", { category: "biscuit", sort: "least_sugar" });
    expect(answer.products.map((row: Any) => row.name)).toEqual(["Light", "Sweet", "Unknown"]);
    expect(answer).toMatchObject({ total: 967, category: "biscuits", matched: "category" });
    expect(answer.products[0].brand).toBe("Sun feast");
    const query = new URL(kit.calls[0]!).searchParams.get("q");
    expect(query).toBe('categories:"en:biscuits" countries:"en:india"');

    const byName = world(ID, [
      ["categories%3A", { count: 0, hits: [] }],
      ["search.openfoodfacts.org", hits],
    ]);
    const named = await byName.run("search_category", {
      category: 'maggi" OR x:',
      nutriScore: "a",
    });
    expect(named).toMatchObject({ ok: true, matched: "name" });
    // The owner's words never reach the query language of the search as operators or quotes.
    expect(new URL(byName.calls[1]!).searchParams.get("q")).toBe(
      'maggi or x countries:"en:india" nutriscore_grade:a',
    );

    const older = world(ID, [
      ["search.openfoodfacts.org", "down", 502],
      ["api/v2/search", { count: 1, products: [hit("Old", 1)] }],
    ]);
    expect(await older.run("search_category", { category: "oats" })).toMatchObject({ total: 1 });
    const closed = world(ID, [
      ["search.openfoodfacts.org", "down", 502],
      ["api/v2/search", "<html>sign in</html>", 503],
    ]);
    expect((await closed.run("search_category", { category: "oats" })).error).toMatch(
      /barcode lookup may still work/,
    );
    expect(await closed.run("search_category", { category: "नमकीन" })).toMatchObject({ ok: false });
  });

  it("checks for what must be avoided and never calls a food safe", async () => {
    const { run } = world(ID, [NUTELLA, PARLE]);
    const answer = await run("allergens", {
      barcode: "3017620422003",
      avoid: "doodh aur peanut, hazelnut",
    });
    expect(answer.checks).toEqual([
      { asked: "doodh", result: "contains" },
      { asked: "peanut", result: "not listed" },
      { asked: "hazelnut", result: "contains" },
    ]);
    expect(answer.answer).toMatch(/does not prove it is free of it/);
    expect(answer.answer).toMatch(/trust only the label/);
    expect(answer.answer).not.toMatch(/\bsafe\b/);
    // Nothing entered: unknown, not "no".
    const parle = await run("allergens", { barcode: "8901719134845", avoid: "milk" });
    expect(parle.checks[0].result).toBe("unknown");
    // A list in another language cannot be read for a word, so it proves nothing either.
    const french = { product: { code: "8900000000005", ingredients_text: "farine, sucre, noix" } };
    const foreign = await world(ID, [["8900000000005", french]]).run("allergens", {
      barcode: "8900000000005",
      avoid: "coconut",
    });
    expect(foreign.checks[0].result).toBe("unknown");
    const spices = {
      product: { code: "8900000000005", ingredients_text_en: "Rice, coconuts, CORIANDER seeds" },
    };
    const words = await world(ID, [["8900000000005", spices]]).run("allergens", {
      barcode: "8900000000005",
      avoid: "coconut, coriander, garlic",
    });
    expect(words.checks.map((entry: Any) => entry.result)).toEqual([
      "contains",
      "contains",
      "not listed",
    ]);
  });
});

describe("answers that must not mislead", () => {
  it("does not take a storm over the Bay of Bengal for a warning in West Bengal", async () => {
    const row = (area: string, message: string, id: string) => ({
      ...FIX.sachet[0],
      identifier: id,
      area_description: area,
      warning_message: message,
      alert_source: "SDMA",
    });
    const rows = [
      row("Puri, Ganjam districts", "Depression over the Bay of Bengal", "1700000000000001"),
      row("Puri", "बंगाल की खाड़ी में दबाव", "1700000000000002"),
      row("Howrah district of West Bengal", "Storm over Bay of Bengal", "1700000000000003"),
    ];
    const { run } = world("tools/knowledge/alerts", [["FetchAllAlertDetails", rows]]);
    const answer = await run("india_warnings", { place: "West Bengal" });
    expect(answer.warnings.map((one: Any) => one.area)).toEqual(["Howrah district of West Bengal"]);
    const none = await run("india_warnings", { place: "Kerala" });
    expect(none.answer).toMatch(/lists no warning in force for Kerala right now/);
  });

  it("calls Kp 4.67 a G1 storm and 5.67 a G2 storm, as NOAA does", async () => {
    const at = async (kp: number, scale: string | null) =>
      (
        await world("tools/knowledge/space", [
          ["noaa-scales", FIX.scales],
          [
            "k-index-forecast",
            [
              {
                time_tag: "2026-12-26T00:00:00",
                kp,
                observed: "predicted",
                ...(scale ? { noaa_scale: scale } : {}),
              },
            ],
          ],
        ]).run("solar_weather")
      ).kpPeak.stormLevel;
    expect(await at(4.67, "G1")).toBe(1);
    expect(await at(4.67, null)).toBe(1);
    expect(await at(5.67, null)).toBe(2);
    expect(await at(8.67, null)).toBe(4);
    expect(await at(9, null)).toBe(5);
    expect(await at(4.33, null)).toBe(0);
  });

  describe("allergens", () => {
    const check = async (product: Record<string, unknown>, avoid: string) =>
      (
        await world("tools/knowledge/food-facts", [
          ["8900000000005", { product: { code: "8900000000005", ...product } }],
        ]).run("allergens", { barcode: "8900000000005", avoid })
      ).checks.map((row: Any) => row.result);

    it("reads the whole ingredient list, not only the part it shows", async () => {
      const long = `${"Rice flour, sugar, permitted colour, ".repeat(60)}peanuts`;
      expect(long.length).toBeGreaterThan(1500);
      expect(await check({ ingredients_text_en: long }, "peanut")).toEqual(["contains"]);
    });
    it("knows the words Indian labels use", async () => {
      const text = "Suji, Sooji, Soyabean oil, Buttermilk powder, Cashewnut bits, Sodium caseinate";
      expect(await check({ ingredients_text_en: text }, "soy, milk, kaju, gluten")).toEqual([
        "contains",
        "contains",
        "contains",
        "contains",
      ]);
      expect(await check({ ingredients_text_en: "Groundnut oil" }, "मूँगफली")).toEqual(["contains"]);
      expect(await check({ ingredients_text_en: "Sodium caseinate, salt" }, "milk")).toEqual([
        "contains",
      ]);
    });
    it("does not say 'not listed' for a word it could not look for", async () => {
      expect(await check({ ingredients_text_en: "Rice, salt" }, "धनिया")).toEqual(["unknown"]);
      expect(await check({ allergens_tags: ["en:milk"] }, "coconut")).toEqual(["unknown"]);
      expect(await check({ allergens_tags: ["en:milk"] }, "peanut")).toEqual(["not listed"]);
    });
  });
});
