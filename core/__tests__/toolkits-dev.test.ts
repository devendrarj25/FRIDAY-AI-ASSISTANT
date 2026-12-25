// Security Advisories, Package Lookup, Papers and Books & Shows. Every network answer is a trimmed real one from
// fixtures/toolkits/dev-lookups.json (or a small one written here) through a fake fetch: no network, no real waiting,
// and a fixed clock. Lock files, citations, ISBNs, CVSS and the reading list run for real.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const require_ = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../..");
const F = JSON.parse(
  fs.readFileSync(path.join(__dirname, "fixtures", "toolkits", "dev-lookups.json"), "utf8"),
) as Record<string, any>;

// Toolkit answers are loose JSON objects; the assertions below pin their shape.
type Result = any;
type Run = (input: Record<string, unknown>, ctx?: Record<string, unknown>) => Promise<Result>;
const IDS = {
  security: "tools/developer/security-advisories",
  packages: "tools/developer/package-lookup",
  papers: "tools/knowledge/papers",
  books: "tools/knowledge/books-shows",
} as const;
const kit = (id: string) =>
  require_(path.join(ROOT, id, "index.cjs")) as { run: Run; actions: string[] };
const lib = (rel: string) => require_(path.join(ROOT, rel)) as any;
const manifest = (id: string): Result =>
  JSON.parse(fs.readFileSync(path.join(ROOT, id, "tool.json"), "utf8"));
const runtimeModule = require_("../../electron/toolkit-runtime.cjs");
const api = lib("tools/knowledge/papers/lib/api.cjs");
const NOW = Date.parse("2026-12-25T06:00:00Z");

let tmp = "";
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "friday-kits-dev-")));
  api.resetQueues();
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

type Answer = unknown | (() => Response);
type Call = { url: string; body: any; headers: Record<string, string> };

/** A fake internet: the first route whose text is in the address answers (JSON, text or a Response); else 404. */
function world(routes: Array<[string, Answer]>, extra: Record<string, unknown> = {}) {
  // Another internet starts with an empty cache.
  fs.rmSync(path.join(tmp, "cache"), { recursive: true, force: true });
  const calls: Call[] = [];
  const waits: number[] = [];
  const clock = { t: NOW };
  const state = { offline: false };
  const runtime = runtimeModule.createRuntime({
    now: () => clock.t,
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetch: async (url: string, init: { headers?: Record<string, string>; body?: string }) => {
      calls.push({
        url: String(url),
        body: init.body ? JSON.parse(init.body) : null,
        headers: { ...(init.headers || {}) },
      });
      if (state.offline) throw new Error("getaddrinfo ENOTFOUND");
      const hit = routes.find(([part]) => String(url).includes(part));
      if (!hit) return new Response("not found", { status: 404 });
      if (typeof hit[1] === "function") return (hit[1] as () => Response)();
      return new Response(typeof hit[1] === "string" ? hit[1] : JSON.stringify(hit[1]), {
        status: 200,
      });
    },
  });
  const ctx = {
    root: tmp,
    folders: { workspace: tmp, read: [], write: [], readOnly: [] },
    deps: {
      runtime,
      now: () => clock.t,
      sleep: async (ms: number) => {
        waits.push(ms);
        clock.t += ms;
      },
      settings: { get: (key: string) => (key === "timeZone" ? "Asia/Kolkata" : null) },
      ...extra,
    },
  };
  return { ctx, calls, waits, clock, state };
}

describe("the manifests", () => {
  it("declare honest tiers, network flags and phrases in English, Hinglish and Hindi", () => {
    const counts = { security: 6, packages: 7, papers: 7, books: 10 };
    for (const [name, id] of Object.entries(IDS)) {
      const m = manifest(id);
      expect(Object.keys(m.actions), id).toHaveLength(counts[name as keyof typeof counts]);
      expect([...kit(id).actions].sort()).toEqual(Object.keys(m.actions).sort());
      for (const [action, spec] of Object.entries<Result>(m.actions)) {
        const where = `${id}#${action}`;
        const writes = ["save_pdf", "list_add", "list_remove"].includes(action);
        expect(spec.risk, where).toBe(writes ? "write" : "safe");
        expect(spec.default, where).toBe(writes ? "ask" : "on");
        expect(spec.phrases.length, where).toBeGreaterThanOrEqual(3);
        expect(
          spec.phrases.some((row: string) => /\p{Script=Devanagari}/u.test(row)),
          where,
        ).toBe(true);
        expect(Boolean(spec.network), where).toBe(
          !["list", "list_add", "list_remove"].includes(action),
        );
        for (const phrase of spec.phrases as string[])
          for (const [, slot] of phrase.matchAll(/\{(\w+)\}/g))
            expect(spec.params.properties[slot!], `${where}: ${phrase}`).toBeDefined();
      }
    }
    expect(manifest(IDS.security).requires.secrets).toEqual(["nvd.key"]);
    expect(manifest(IDS.papers).requires.secrets).toEqual(["openalex.key"]);
    // The notice NVD asks every user of its service to show.
    expect(manifest(IDS.security).description).toContain(
      "This product uses the NVD API but is not endorsed or certified by the NVD.",
    );
  });

  it("answer an unknown action and an offline PC honestly", async () => {
    const offline: Array<[string, Record<string, unknown>]> = [
      [IDS.security, { action: "cve", cve: "CVE-2021-44228" }],
      [IDS.security, { action: "package_vulns", package: "lodash", version: "4.17.20" }],
      [IDS.packages, { action: "latest", package: "react" }],
      [IDS.packages, { action: "search", query: "pdf" }],
      [IDS.papers, { action: "search", query: "graph networks" }],
      [IDS.books, { action: "book_search", query: "godan" }],
      [IDS.books, { action: "tv_schedule" }],
    ];
    for (const [id, input] of offline) {
      expect((await kit(id).run({ action: "nope" })).error).toMatch(/Unknown action/);
      const w = world([]);
      w.state.offline = true;
      const got = await kit(id).run(input, w.ctx);
      expect(got.ok, JSON.stringify(input)).toBe(false);
      expect(got.error, JSON.stringify(input)).toMatch(/Could not reach/);
    }
  });
});

describe("polite access to public services", () => {
  const make = (w: ReturnType<typeof world>, gapMs = 3000) =>
    api.createApi(
      { ...w.ctx.deps, root: tmp, toolCtx: w.ctx },
      {
        toolkit: "papers",
        hosts: { a: { base: "https://one.example.org", label: "One", gapMs } },
      },
    );

  it("keeps one request at a time per host with the gap it asks for, and none for a cached answer's successor", async () => {
    const w = world([["one.example.org", { ok: 1 }]]);
    const one = make(w);
    await Promise.all([one.request("a", "/1"), one.request("a", "/2"), one.request("a", "/3")]);
    expect(w.waits).toEqual([3000, 3000]);
    expect(w.calls[0]!.headers["user-agent"]).toMatch(/^FRIDAY-desktop/);
    w.clock.t += 5000;
    expect(await one.request("a", "/1")).toMatchObject({ ok: true, cached: true });
    await one.request("a", "/4");
    expect(w.waits).toHaveLength(2);
  });

  it("waits as long as a 429 says once, then stops asking; a 403 is never retried", async () => {
    let left = 1;
    const w = world([
      [
        "/busy",
        () =>
          left-- > 0
            ? new Response("", { status: 429, headers: { "retry-after": "2" } })
            : new Response("{}", { status: 200 }),
      ],
      ["/full", () => new Response("", { status: 429, headers: { "retry-after": "120" } })],
      ["/no", () => new Response("", { status: 403 })],
    ]);
    const one = make(w, 0);
    expect((await one.request("a", "/busy")).ok).toBe(true);
    expect(w.waits).toEqual([2000]);
    expect((await one.request("a", "/no")).error).toBe("One answered 403.");
    expect(w.calls.filter((call) => call.url.endsWith("/no"))).toHaveLength(1);
    expect(await one.request("a", "/full")).toMatchObject({ ok: false, rateLimited: true });
    const before = w.calls.length;
    expect((await one.request("a", "/busy2")).error).toMatch(/slow down\. Try again in 1[12]\d s/);
    expect(w.calls).toHaveLength(before);
  });

  it("answers from an old copy when the network is gone, and says so", async () => {
    const w = world([["one.example.org", { n: 7 }]]);
    const one = make(w, 0);
    await one.request("a", "/x", { ttlMs: 1000 });
    w.clock.t += 60_000;
    w.state.offline = true;
    const old = await one.request("a", "/x", { ttlMs: 1000 });
    expect(old).toMatchObject({ ok: true, cached: true, stale: true, body: { n: 7 } });
    expect(api.freshness(old)).toMatchObject({
      stale: true,
      note: expect.stringMatching(/last copy/),
    });
  });

  it("makes plain text of markup without eating a less-than sign", () => {
    expect(api.plainText("<jats:p>We show p &lt; 0.05 &amp; r&#178; for a < b.</jats:p>")).toBe(
      "We show p < 0.05 & r² for a < b.",
    );
  });
});

describe("Package Lookup", () => {
  const { run } = kit(IDS.packages);
  const npm: Array<[string, Answer]> = [
    ["registry.npmjs.org/react/latest", F["npm-react-latest"]],
    ["registry.npmjs.org/-/v1/search", F["npm-search"]],
    ["api.npmjs.org/downloads", F["npm-react-downloads"]],
  ];
  const crates: Array<[string, Answer]> = [
    ["crates.io/api/v1/crates/serde", F["crates-serde"]],
    [":requirements", F["deps-serde-requirements"]],
    ["packages/serde/versions/", F["deps-serde-version"]],
    ["cargo/packages/serde", F["deps-serde"]],
  ];
  const pypi: Array<[string, Answer]> = [
    ["pypi.org/pypi/requests/json", F["pypi-requests"]],
    ["pypistats.org", F["pypi-stats"]],
  ];

  it("compares versions the way each registry writes them", () => {
    const { compareVersions, isPrerelease, shapeOf } = lib(
      "tools/developer/package-lookup/lib/versions.cjs",
    );
    const order = [
      "1.0.dev1",
      "1.0a1",
      "1.0b2",
      "1.0rc1",
      "1.0",
      "1.0.post1",
      "1.0.1",
      "1.2",
      "1.10.0",
      "1!0.1",
    ];
    const mixed = [...order].reverse().sort(compareVersions);
    expect(mixed).toEqual(order);
    expect(compareVersions("v1.0", "1.0.0")).toBe(0);
    expect(compareVersions("2.0.0-beta.2", "2.0.0-beta.10")).toBeLessThan(0);
    expect(compareVersions("1.0.0+build5", "1.0.0")).toBe(0);
    expect(compareVersions("33.0.0-jre", "33.0.0")).toBe(0);
    for (const [version, eco, yes] of [
      ["2.0.0-canary.3", "npm", true],
      ["3.1rc1", "pypi", true],
      ["33.1.0-jre", "maven", false],
      ["v0.0.0-20140617234234-15216a0883d1", "go", true],
      ["1.2.3", "npm", false],
    ] as const)
      expect(isPrerelease(version, eco), version).toBe(yes);
    expect([
      shapeOf("@types/node"),
      shapeOf("junit:junit"),
      shapeOf("github.com/a/b"),
      shapeOf("react"),
    ]).toEqual(["npm", "maven", "go", null]);
  });

  it("tells the newest version, with its date, and says when a name is on several registries", async () => {
    const w = world([...npm, ...crates]);
    const serde = await run({ action: "latest", package: "serde", ecosystem: "crates" }, w.ctx);
    expect(serde).toMatchObject({
      ok: true,
      ecosystem: "crates",
      name: "serde",
      version: "1.0.230",
      advisories: [],
    });
    expect(serde.answer).toContain("serde 1.0.230 is the newest release on crates.io");
    // A name without a registry: PyPI's requests is downloaded more than the small npm package of that name.
    const both = world([
      [
        "registry.npmjs.org/requests/latest",
        { ...F["npm-react-latest"], name: "requests", version: "0.3.0" },
      ],
      ["api.npmjs.org/downloads", { downloads: 900, start: "2026-12-18", end: "2026-12-24" }],
      ...pypi,
    ]);
    const got = await run({ action: "latest", package: "requests" }, both.ctx);
    expect(got).toMatchObject({
      ecosystem: "pypi",
      version: F["pypi-requests"].info.version,
      alsoOn: ["npm"],
    });
    expect(got.answer).toContain("The same name is also on npm.");
  });

  it("shows details and only the packages a normal install needs", async () => {
    const w = world([
      ["registry.npmjs.org/react-dom/latest", { ...F["npm-react-latest"], name: "react-dom" }],
      [":requirements", F["deps-react-dom-requirements"]],
      ["react-dom/versions/18.2.0", F["deps-react-dom-version"]],
    ]);
    const got = await run(
      { action: "info", package: "react-dom", version: "v18.2.0", ecosystem: "npm" },
      w.ctx,
    );
    expect(got).toMatchObject({
      version: "18.2.0",
      published: "2022-06-14",
      licence: "MIT",
      dependencyCount: 2,
    });
    expect(got.dependencies[0]).toEqual({ name: "loose-envify", requirement: "^1.1.0" });
    expect(got.answer).toContain(`The newest is ${F["npm-react-latest"].version}.`);
    // serde's own table: the optional and the never-built entries are not counted.
    const serde = await run(
      { action: "info", package: "serde", ecosystem: "crates" },
      world([...crates]).ctx,
    );
    expect(serde).toMatchObject({ dependencyCount: 0, optionalDependencyCount: 1 });
  });

  it("refuses a version nobody published and a name that is none", async () => {
    const w = world([["registry.npmjs.org/react/latest", F["npm-react-latest"]]]);
    expect(
      (await run({ action: "info", package: "react", version: "99.0.0", ecosystem: "npm" }, w.ctx))
        .error,
    ).toBe("react has no version 99.0.0 on npm.");
    expect((await run({ action: "latest", package: "zzz-no" }, w.ctx)).error).toMatch(
      /no package called "zzz-no" on npm, PyPI/,
    );
    expect((await run({ action: "latest", package: "../etc" }, w.ctx)).error).toMatch(
      /not a package name/,
    );
    expect(
      (await run({ action: "latest", package: "junit", ecosystem: "maven" }, w.ctx)).error,
    ).toMatch(/group:artifact/);
  });

  it("lists versions newest first and hides test releases unless asked", async () => {
    const w = world([...crates]);
    const got = await run(
      { action: "versions", package: "serde", ecosystem: "crates", limit: 2 },
      w.ctx,
    );
    expect(got.versions.map((row: Result) => row.version)).toEqual(["1.0.230", "1.0.99"]);
    expect(got).toMatchObject({ total: 6, prereleasesHidden: 1 });
    const all = await run(
      { action: "versions", package: "serde", ecosystem: "crates", prerelease: true },
      w.ctx,
    );
    expect(all.versions.map((row: Result) => row.version)).toContain("0.8.0-rc1");
  });

  it("compares packages and names the one it could not find", async () => {
    const w = world([...npm, ...crates]);
    const got = await run(
      { action: "compare", packages: "react vs nope-zz", ecosystem: "npm" },
      w.ctx,
    );
    expect(got.packages[0]).toMatchObject({
      name: "react",
      downloadsLastWeek: 296044206,
      licence: "MIT",
    });
    expect(got.packages[1].error).toMatch(/no package called "nope-zz" on npm/);
    expect((await run({ action: "compare", packages: "react" }, w.ctx)).error).toMatch(
      /two to five/,
    );
    expect((await run({ action: "compare", packages: "a,b,c,d,e,f" }, w.ctx)).error).toMatch(
      /At most five/,
    );
  });

  it("counts downloads where the registry publishes them, and says where it does not", async () => {
    const w = world([
      ...npm,
      ...pypi,
      [
        "maven/packages",
        {
          packageKey: { name: "junit:junit" },
          versions: [{ versionKey: { version: "4.13.2" }, isDefault: true }],
        },
      ],
    ]);
    expect(
      (await run({ action: "downloads", package: "react", ecosystem: "npm" }, w.ctx)).answer,
    ).toContain("296,044,206 downloads in the last week (2026-12-18 to 2026-12-24)");
    expect(
      (await run({ action: "downloads", package: "requests", ecosystem: "pypi" }, w.ctx)).lastMonth,
    ).toBe(1492328943);
    expect((await run({ action: "downloads", package: "junit:junit" }, w.ctx)).error).toBe(
      "Maven Central does not publish download counts.",
    );
  });

  it("explains licences by their parts and never guesses an unusual one", async () => {
    const { explainLicence, pypiLicence } = lib("tools/developer/package-lookup/lib/packages.cjs");
    expect(explainLicence("(MIT OR GPL-3.0-only)")).toMatchObject({
      choice: true,
      parts: [{ kind: "permissive" }, { kind: "strong copyleft" }],
    });
    expect(explainLicence("AGPL-3.0-or-later").parts[0].kind).toBe("network copyleft");
    expect(explainLicence("LGPL-2.1").parts[0].kind).toBe("weak copyleft");
    expect(explainLicence("Weird-1.0").parts[0].kind).toBe("unknown");
    expect(
      pypiLicence({
        license: "x".repeat(900),
        classifiers: ["License :: OSI Approved :: MIT License"],
      }),
    ).toBe("MIT License");
    const w = world([...crates]);
    expect(
      (await run({ action: "licence", package: "serde", ecosystem: "crates" }, w.ctx)).answer,
    ).toMatch(/Apache-2\.0 OR MIT\. Pick one: .* not legal advice/);
  });

  it("searches where a registry can, and gives the page to search on where it cannot", async () => {
    const w = world([...npm, ...pypi]);
    const got = await run({ action: "search", query: "pdf parser", ecosystem: "npm" }, w.ctx);
    expect(got.count).toBe(2);
    expect(JSON.stringify(got)).not.toMatch(/@\w+\.com/);
    const py = await run({ action: "search", query: "requests", ecosystem: "pypi" }, w.ctx);
    expect(py.results[0]).toMatchObject({ name: "requests", ecosystem: "pypi" });
    expect(py.searchPage).toBe("https://pypi.org/search/?q=requests");
    const none = await run({ action: "search", query: "read barcodes", ecosystem: "pypi" }, w.ctx);
    expect(none).toMatchObject({ ok: true, count: 0 });
    expect(none.answer).toMatch(/offers no search service/);
  });
});

describe("Security Advisories", () => {
  const { run } = kit(IDS.security);
  const intel: Array<[string, Answer]> = [
    ["known_exploited_vulnerabilities.json", F["kev"]],
    ["api.first.org", F["epss"]],
  ];

  it("computes the CVSS v3 score of a vector as published", () => {
    const { cvss3Score, severityOf } = lib("tools/developer/security-advisories/lib/cvss.cjs");
    expect(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:C/C:H/I:H/A:H")).toBe(10);
    expect(cvss3Score("CVSS:3.1/AV:N/AC:L/PR:H/UI:N/S:U/C:H/I:H/A:H")).toBe(7.2);
    expect(cvss3Score("CVSS:3.0/AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N")).toBe(6.1);
    expect(cvss3Score("CVSS:3.1/AV:L/AC:L/PR:N/UI:N/S:U/C:N/I:N/A:N")).toBe(0);
    expect(cvss3Score("CVSS:4.0/AV:N/AC:L")).toBeNull();
    expect([severityOf(9), severityOf(8.9), severityOf(4), severityOf(0.1)]).toEqual([
      "critical",
      "high",
      "medium",
      "low",
    ]);
  });

  it("explains a CVE: severity, attacks seen, the forecast, the fix, and no exploit link", async () => {
    const w = world([
      ["services.nvd.nist.gov", F["nvd-log4j"]],
      ["vulns/CVE-2021-44228", { ...F["osv-log4j-cve"], aliases: ["GHSA-jfh8-c2jp-5v3q"] }],
      ["vulns/GHSA-jfh8", F["osv-log4j-ghsa"]],
      ...intel,
    ]);
    const got = await run({ action: "cve", cve: "what about cve-2021-44228?" }, w.ctx);
    expect(got).toMatchObject({
      ok: true,
      id: "CVE-2021-44228",
      severity: "critical",
      score: 10,
      exploited: true,
      exploitedSince: "2021-12-10",
      priority: "now",
    });
    expect(got.packages[0]).toMatchObject({
      ecosystem: "maven",
      name: "org.apache.logging.log4j:log4j-core",
    });
    expect(got.packages[0].fixedIn).toContain("2.15.0");
    expect(got.answer).toMatch(/Patch it now: CISA/);
    expect(got.attribution).toContain("not endorsed or certified by the NVD");
    expect(
      F["nvd-log4j"].vulnerabilities[0].cve.references.some((row: Result) =>
        row.tags.includes("Exploit"),
      ),
    ).toBe(true);
    expect(got.links.join(" ")).not.toMatch(/packetstorm|exploit/i);
  });

  it("still answers from OSV when NVD is silent, and says what it does not know", async () => {
    const w = world([
      ["services.nvd.nist.gov", () => new Response("", { status: 503 })],
      ["vulns/", F["osv-lodash"].vulns.find((row: Result) => row.id === "GHSA-35jh-r3h4-6jhm")],
      ["known_exploited", () => new Response("", { status: 500 })],
      ["api.first.org", { data: [] }],
    ]);
    const got = await run({ action: "cve", cve: "CVE-2021-23337" }, w.ctx);
    expect(got).toMatchObject({ ok: true, severity: "high", exploited: null, likelihood: null });
    expect(got.answer).toMatch(/NVD did not answer.*exploited flaws did not answer/s);
    expect((await run({ action: "cve", cve: "log4shell" }, w.ctx)).error).toMatch(
      /Give the CVE number/,
    );
  });

  it("uses the NVD key only through the vault, in NVD's own header", async () => {
    const asked: Result[] = [];
    const w = world([["vulns/", F["osv-log4j-cve"]], ...intel], {
      secrets: {
        has: (id: string) => id === "nvd.key",
        fetch: async (id: string, url: string, options: Result) => {
          asked.push({ id, url, options });
          return { ok: true, status: 200, text: JSON.stringify(F["nvd-log4j"]) };
        },
      },
    });
    expect((await run({ action: "cve", cve: "CVE-2021-44228" }, w.ctx)).score).toBe(10);
    expect(asked[0]).toMatchObject({ id: "nvd.key", options: { header: "apiKey", prefix: "" } });
  });

  const lodash: Array<[string, Answer]> = [
    ["api.osv.dev/v1/query", F["osv-lodash"]],
    ["npm/packages/lodash", { versions: [{ versionKey: { version: "4.17.20" } }] }],
    ...intel,
  ];

  it("names the release that fixes every flaw of a version", async () => {
    const w = world(lodash);
    const got = await run({ action: "package_vulns", package: "lodash@4.17.20" }, w.ctx);
    const [row] = got.results;
    expect(row).toMatchObject({
      ecosystem: "npm",
      package: "lodash",
      version: "4.17.20",
      affected: true,
      count: 4,
    });
    const fixes = row.vulnerabilities.flatMap((one: Result) => one.fixedIn);
    expect(fixes).toContain("4.17.21");
    expect(got.upgradeTo).toBe("4.18.0");
    expect(row.vulnerabilities[0].severity).toBe("high");
    expect(w.calls.find((call) => call.url.endsWith("/v1/query"))!.body).toEqual({
      package: { name: "lodash", ecosystem: "npm" },
      version: "4.17.20",
    });
  });

  it("counts one flaw once when two databases describe it, and reads the fix of the right branch", async () => {
    const affected = (events: Result[]) => [
      { package: { name: "Foo_Bar", ecosystem: "PyPI" }, ranges: [{ type: "ECOSYSTEM", events }] },
    ];
    const w = world([
      [
        "/v1/query",
        {
          vulns: [
            {
              id: "PYSEC-2026-1",
              aliases: ["CVE-2026-1111"],
              details: "Bad thing.\n\n```python\nexploit()\n```",
              affected: affected([
                { introduced: "0" },
                { fixed: "2.5" },
                { introduced: "3.0" },
                { fixed: "3.2" },
              ]),
            },
            {
              id: "GHSA-aaaa-bbbb-cccc",
              aliases: ["CVE-2026-1111"],
              summary: "Bad thing",
              database_specific: { severity: "MODERATE" },
              affected: affected([{ introduced: "3.0" }, { fixed: "3.2" }]),
            },
            {
              id: "PYSEC-2026-2",
              aliases: ["CVE-2026-2222"],
              details: "Another.",
              withdrawn: "2026-01-01T00:00:00Z",
              affected: [],
            },
          ],
        },
      ],
      ["pypi/packages/foo-bar", { versions: [{ versionKey: { version: "3.1" } }] }],
      ...intel,
    ]);
    const got = await run(
      { action: "package_vulns", package: "foo-bar", version: "3.1", ecosystem: "pypi" },
      w.ctx,
    );
    expect(got.results[0].vulnerabilities).toHaveLength(1);
    expect(got.results[0].vulnerabilities[0]).toMatchObject({
      id: "GHSA-aaaa-bbbb-cccc",
      severity: "medium",
      fixedIn: ["3.2"],
    });
    expect(JSON.stringify(got)).not.toContain("exploit()");
  });

  it("never calls a misspelt package or an unknown version safe", async () => {
    const w = world([
      ["/v1/query", {}],
      ["npm/packages/react", { versions: [{ versionKey: { version: "19.0.0" } }] }],
      ...intel,
    ]);
    expect(
      (await run({ action: "package_vulns", package: "raect", ecosystem: "npm" }, w.ctx)).error,
    ).toMatch(/no package called "raect" on npm, so nothing was checked/);
    const odd = await run(
      { action: "package_vulns", package: "react", version: "99.1", ecosystem: "npm" },
      w.ctx,
    );
    expect(odd.answer).toMatch(/not a published version/);
    const good = await run(
      { action: "package_vulns", package: "react", version: "19.0.0", ecosystem: "npm" },
      w.ctx,
    );
    expect(good).toMatchObject({ ok: true, affected: false });
    expect(good.answer).toContain("no known vulnerability in OSV today");
    expect(
      (await run({ action: "package_vulns", package: "react", version: "latest" }, w.ctx)).error,
    ).toMatch(/exact version/);
  });

  describe("lock files", () => {
    const { parseLockfile } = lib("tools/developer/security-advisories/lib/lockfiles.cjs");
    const names = (got: Result) =>
      got.packages.map((row: Result) => `${row.name}@${row.version}`).sort();

    it("reads every kind, with Windows line ends, and leaves private packages out", () => {
      const npm3 = parseLockfile(
        "package-lock.json",
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": { name: "app", version: "1.0.0" },
            "packages/own": { version: "1.0.0" },
            "node_modules/own": { resolved: "packages/own", link: true },
            "node_modules/a": {
              version: "1.0.0",
              resolved: "https://registry.npmjs.org/a/-/a-1.0.0.tgz",
            },
            "node_modules/a/node_modules/@s/b": {
              version: "2.0.0",
              resolved: "https://registry.npmjs.org/x",
            },
            "node_modules/alias": {
              name: "real",
              version: "3.0.0",
              resolved: "https://registry.npmjs.org/x",
            },
            "node_modules/secret-lib": {
              version: "9.0.0",
              resolved: "https://npm.corp.example/secret-lib.tgz",
            },
            "node_modules/fromgit": {
              version: "1.0.0",
              resolved: "git+ssh://git@github.com/x/y.git#1",
            },
          },
        }),
      );
      expect(names(npm3)).toEqual(["@s/b@2.0.0", "a@1.0.0", "real@3.0.0"]);
      expect(npm3.skippedPrivate).toBe(2);
      const npm1 = parseLockfile(
        "npm-shrinkwrap.json",
        JSON.stringify({
          dependencies: {
            a: { version: "1.0.0", dependencies: { b: { version: "2.0.0" } } },
            al: { version: "npm:@s/real@4.0.0" },
          },
        }),
      );
      expect(names(npm1)).toEqual(["@s/real@4.0.0", "a@1.0.0", "b@2.0.0"]);
      const crlf = (text: string) => text.replace(/\n/g, "\r\n");
      const yarn1 = parseLockfile(
        "yarn.lock",
        crlf(
          `# yarn lockfile v1\n\n"@s/a@^1.0.0", "@s/a@^1.1.0":\n  version "1.2.0"\n  resolved "https://registry.yarnpkg.com/@s/a/-/a-1.2.0.tgz#1"\n\nb@^2:\n  version "2.0.1"\n  resolved "https://npm.corp.example/b.tgz"\n`,
        ),
      );
      expect(names(yarn1)).toEqual(["@s/a@1.2.0"]);
      expect(yarn1.skippedPrivate).toBe(1);
      const berry = parseLockfile(
        "yarn.lock",
        `__metadata:\n  version: 8\n\n"app@workspace:.":\n  version: 0.0.0-use.local\n  resolution: "app@workspace:."\n\n"x@npm:^1.0.0":\n  version: 1.4.0\n  resolution: "x@npm:1.4.0"\n`,
      );
      expect(names(berry)).toEqual(["x@1.4.0"]);
      const pnpm = parseLockfile(
        "pnpm-lock.yaml",
        crlf(
          `lockfileVersion: '9.0'\n\nimporters:\n  .:\n    dependencies: {}\n\npackages:\n\n  '@s/a@1.0.0':\n    resolution: {integrity: sha512-x}\n\n  /b@2.0.0(react@18.0.0):\n    resolution: {integrity: sha512-x}\n\n  /c/3.0.0_react@18.0.0:\n    resolution: {integrity: sha512-x}\n\n  secret@1.0.0:\n    resolution: {tarball: https://npm.corp.example/s.tgz}\n\nsnapshots:\n\n  z@9.9.9: {}\n`,
        ),
      );
      expect(names(pnpm)).toEqual(["@s/a@1.0.0", "b@2.0.0", "c@3.0.0"]);
      expect(pnpm.skippedPrivate).toBe(1);
      const cargo = parseLockfile(
        "Cargo.lock",
        crlf(
          `version = 4\n\n[[package]]\nname = "mine"\nversion = "0.1.0"\n\n[[package]]\nname = "time"\nversion = "0.1.40"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n`,
        ),
      );
      expect(names(cargo)).toEqual(["time@0.1.40"]);
      const poetry = parseLockfile(
        "poetry.lock",
        `[[package]]\nname = "jinja2"\nversion = "3.1.2"\n\n[package.dependencies]\nMarkupSafe = ">=2.0"\n\n[[package]]\nname = "corp"\nversion = "1.0"\n\n[package.source]\ntype = "legacy"\nurl = "https://pypi.corp.example/simple"\n`,
      );
      expect(names(poetry)).toEqual(["jinja2@3.1.2"]);
      const uv = parseLockfile(
        "uv.lock",
        `[[package]]\nname = "app"\nversion = "0.1.0"\nsource = { virtual = "." }\n\n[[package]]\nname = "idna"\nversion = "3.4"\nsource = { registry = "https://pypi.org/simple" }\n\n[[package]]\nname = "corp"\nversion = "1"\nsource = { registry = "https://pypi.corp.example/simple" }\n`,
      );
      expect(names(uv)).toEqual(["idna@3.4"]);
      expect(uv.skippedPrivate).toBe(1);
    });

    it("reads requirements.txt: pins, extras, hashes, includes, and a private index", () => {
      const body = `# tools\r\n-r base.txt\r\nrequests[socks]==2.31.0 ; python_version > "3.8"\r\nflask>=2\r\nnumpy==1.26.0 \\\r\n    --hash=sha256:abc\r\ndjango==4.*\r\n./local\r\npkg @ https://example.org/pkg.whl\r\n-e git+https://example.org/x.git\r\n`;
      const got = parseLockfile("requirements.txt", body, {
        include: (file: string) =>
          file === "base.txt" ? "-r requirements.txt\nidna==3.4\n" : null,
      });
      expect(names(got)).toEqual(["idna@3.4", "numpy@1.26.0", "requests@2.31.0"]);
      expect(got).toMatchObject({ skippedPrivate: 3, skippedUnpinned: 2 });
      const corp = parseLockfile(
        "requirements-dev.txt",
        "--index-url https://pypi.corp.example/simple\nsecret==1.0\n",
      );
      expect(corp).toMatchObject({ packages: [], skippedPrivate: 1 });
      expect(() => parseLockfile("go.sum", "")).toThrow(/FRIDAY can read package-lock\.json/);
    });

    it("scans a folder: sends names and versions only, and puts the worst first with its fix", async () => {
      fs.writeFileSync(
        path.join(tmp, "package-lock.json"),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            "": { name: "my-private-app", version: "1.0.0" },
            "node_modules/lodash": { version: "4.17.20", resolved: "https://registry.npmjs.org/l" },
            "node_modules/safe": { version: "1.0.0", resolved: "https://registry.npmjs.org/s" },
            "node_modules/secret-lib": { version: "9.0.0", resolved: "https://npm.corp.example/s" },
          },
        }),
      );
      const [first] = F["osv-lodash"].vulns;
      const w = world([
        [
          "querybatch",
          {
            results: [{ vulns: F["osv-lodash"].vulns.map((row: Result) => ({ id: row.id })) }, {}],
          },
        ],
        ...F["osv-lodash"].vulns.map((row: Result) => [`vulns/${row.id}`, row] as [string, Answer]),
        ...intel,
      ]);
      const got = await run({ action: "scan_lockfile" }, w.ctx);
      expect(first).toBeDefined();
      expect(got).toMatchObject({
        ok: true,
        files: ["package-lock.json"],
        checked: 2,
        vulnerablePackages: 1,
        vulnerabilities: 4,
        skippedPrivate: 1,
      });
      expect(got.packages[0]).toMatchObject({
        package: "lodash",
        worst: "high",
        upgradeTo: "4.18.0",
      });
      expect(got.answer).toMatch(
        /1 of 2 packages have known vulnerabilities \(4 in all\).*lodash 4\.17\.20 \(high\) → 4\.18\.0/s,
      );
      expect(got.answer).toContain("the name stays on this PC");
      expect(JSON.stringify(w.calls)).not.toMatch(/secret-lib|my-private-app/);
    });

    it("says plainly when there is nothing to read, and stays inside the allowed folders", async () => {
      const w = world([]);
      expect((await run({ action: "scan_lockfile" }, w.ctx)).error).toMatch(
        /no lock file in that folder/,
      );
      expect(
        (await run({ action: "scan_lockfile", path: "package-lock.json" }, w.ctx)).error,
      ).toMatch(/was not found/);
      expect(
        (
          await run(
            { action: "scan_lockfile", path: path.join(os.tmpdir(), "x", "yarn.lock") },
            w.ctx,
          )
        ).error,
      ).toMatch(/outside the folders/);
      fs.writeFileSync(path.join(tmp, "package-lock.json"), "{ not json");
      expect((await run({ action: "scan_lockfile" }, w.ctx)).error).toMatch(/could not be read/);
      // A service that fails is never read as "nothing found".
      fs.writeFileSync(
        path.join(tmp, "package-lock.json"),
        JSON.stringify({ dependencies: { a: { version: "1.0.0" } } }),
      );
      expect(await run({ action: "scan_lockfile" }, w.ctx)).toMatchObject({
        ok: false,
        error: expect.stringMatching(/Nothing was decided/),
      });
    });
  });

  it("lists attacked flaws by product and by days", async () => {
    const w = world(intel);
    const windows = await run({ action: "exploited_list", query: "Windows" }, w.ctx);
    expect(windows).toMatchObject({ matches: 2 });
    expect(windows.flaws[0]).toMatchObject({
      vendor: "Microsoft",
      product: "Windows",
      added: "2026-12-16",
    });
    expect((await run({ action: "exploited_list", days: 5 }, w.ctx)).matches).toBe(2);
    expect((await run({ action: "exploited_list", query: "nothingsuch" }, w.ctx)).answer).toMatch(
      /does not mean the product has no flaws/,
    );
  });

  it("gives the EPSS forecast with attacks already seen first", async () => {
    const w = world(intel);
    const got = await run(
      { action: "exploit_likelihood", cve: "cve-2024-3094, CVE-2021-44228 and CVE-2026-9999" },
      w.ctx,
    );
    expect(got.scores.map((row: Result) => row.cve)).toEqual([
      "CVE-2021-44228",
      "CVE-2024-3094",
      "CVE-2026-9999",
    ]);
    expect(got.answer).toMatch(/already under attack \(CISA\)/);
    expect(got.answer).toContain("CVE-2026-9999: no EPSS score yet");
    expect((await run({ action: "exploit_likelihood", cve: "x" }, w.ctx)).ok).toBe(false);
  });

  it("tells the end of support for the release the owner means", async () => {
    const w = world([
      ["products/python/", F["eol-python"]],
      ["products/windows/", F["eol-windows"]],
      ["api/v1/products/", F["eol-products"]],
    ]);
    const old = await run({ action: "end_of_life", product: "Python 3.9.7" }, w.ctx);
    expect(old).toMatchObject({ ok: true, ended: true });
    expect(old.answer).toBe(
      "Python 3.9 is out of support since 2025-10-31: it gets no security fixes. Move to Python 3.15.",
    );
    expect((await run({ action: "end_of_life", product: "python3.14" }, w.ctx)).answer).toMatch(
      /is supported until \d{4}-\d\d-\d\d \(\d+ days left\)/,
    );
    const ten = await run({ action: "end_of_life", product: "Windows 10" }, w.ctx);
    expect(ten.releases.map((row: Result) => row.release)).toEqual(["10-22h2", "10-1507"]);
    expect(ten.answer).toMatch(/unless you have extended support/);
    expect(
      (await run({ action: "end_of_life", product: "python", version: "3.99" }, w.ctx)).error,
    ).toMatch(/no Python release "3\.99"/);
    expect((await run({ action: "end_of_life", product: "foozle" }, w.ctx)).error).toMatch(
      /does not cover "foozle"/,
    );
    // The day itself decides, whatever a cached copy says.
    w.clock.t = Date.parse("2040-01-01T00:00:00Z");
    expect((await run({ action: "end_of_life", product: "python 3.15" }, w.ctx)).ended).toBe(true);
  });
});

describe("Papers", () => {
  const { run } = kit(IDS.papers);
  const { readId } = lib("tools/knowledge/papers/lib/papers.cjs");
  const cite = lib("tools/knowledge/papers/lib/cite.cjs");
  const EMPTY = '<feed xmlns="http://www.w3.org/2005/Atom"></feed>';

  it("reads DOIs and arXiv numbers out of links and sentences", () => {
    expect(readId("https://arxiv.org/pdf/1706.03762v5.pdf")).toEqual({ arxivId: "1706.03762v5" });
    expect(readId("arXiv:hep-th/9901001")).toEqual({ arxivId: "hep-th/9901001" });
    expect(readId("https://doi.org/10.48550/arXiv.1706.03762")).toEqual({ arxivId: "1706.03762" });
    expect(readId("(see 10.1038/nature14539).")).toEqual({ doi: "10.1038/nature14539" });
    expect(readId("10.1016/0166-4115(88)90001-2")).toEqual({ doi: "10.1016/0166-4115(88)90001-2" });
    expect(readId("Attention Is All You Need")).toEqual({});
  });

  it("reads an arXiv paper and cites it in three styles", async () => {
    const w = world([["export.arxiv.org", F["arxiv-one"]]]);
    const got = await run({ action: "paper", query: "arXiv:1706.03762" }, w.ctx);
    expect(got).toMatchObject({
      title: "Attention Is All You Need",
      year: 2017,
      category: "cs.CL",
      url: "https://arxiv.org/abs/1706.03762",
    });
    expect(got.authors).toHaveLength(8);
    expect(got.abstract).toMatch(/^The dominant sequence transduction models/);
    const made = await run({ action: "cite", query: "1706.03762" }, w.ctx);
    expect(made.citations.apa).toBe(
      "Vaswani, A., Shazeer, N., Parmar, N., Uszkoreit, J., Jones, L., Gomez, A. N., Kaiser, L., & Polosukhin, I. (2017). Attention Is All You Need (arXiv:1706.03762). arXiv. https://doi.org/10.48550/arXiv.1706.03762",
    );
    expect(made.citations.mla).toBe(
      "Vaswani, Ashish, et al. “Attention Is All You Need.” arXiv, 2017, https://doi.org/10.48550/arXiv.1706.03762.",
    );
    const bib = await run({ action: "bibtex", query: "1706.03762" }, w.ctx);
    expect(bib.bibtex).toMatch(
      /^@misc\{vaswani2017attention,[\s\S]*Gomez, Aidan N\.[\s\S]*eprint = \{1706\.03762\}/,
    );
  });

  it("resolves a DOI at Crossref, elsewhere through doi.org, and refuses what is none", async () => {
    const w = world([
      ["crossref.org/works/10.1038/nature14539", F["crossref-nature"]],
      ["doi.org/10.5281/zenodo.3509134", F["doi-zenodo"]],
    ]);
    const nature = await run(
      { action: "by_doi", doi: "https://doi.org/10.1038/nature14539" },
      w.ctx,
    );
    expect(nature).toMatchObject({
      title: "Deep learning",
      venue: "Nature",
      volume: "521",
      pages: "436-444",
      year: 2015,
    });
    expect(
      (await run({ action: "cite", query: "10.1038/nature14539", style: "apa" }, w.ctx)).answer,
    ).toBe(
      "LeCun, Y., Bengio, Y., & Hinton, G. (2015). Deep learning. Nature, 521(7553), 436–444. https://doi.org/10.1038/nature14539",
    );
    expect(await run({ action: "by_doi", doi: "10.5281/zenodo.3509134" }, w.ctx)).toMatchObject({
      source: "doi",
      year: 2026,
    });
    expect((await run({ action: "by_doi", doi: "10.9999/none" }, w.ctx)).error).toMatch(
      /No paper is registered/,
    );
    expect((await run({ action: "by_doi", doi: "nature" }, w.ctx)).error).toMatch(/not a DOI/);
  });

  it("writes names, signs and page ranges the way the styles ask", () => {
    expect(cite.splitName("Ludwig van Beethoven")).toEqual({
      given: "Ludwig",
      family: "van Beethoven",
    });
    expect(cite.splitName("Martin Luther King Jr.")).toEqual({
      given: "Martin Luther",
      family: "King Jr.",
    });
    const work = {
      title: "R&D at 100% {fast}",
      authors: [
        { given: "Jean-Pierre", family: "Müller" },
        { given: "Anu", family: "Rao" },
      ],
      year: 2020,
      type: "journal-article",
      venue: "A_B",
      pages: "10-20",
      doi: "10.1/x",
    };
    expect(cite.apa(work)).toMatch(/^Müller, J\.-P\., & Rao, A\. \(2020\)\./);
    expect(cite.mla(work)).toMatch(/^Müller, Jean-Pierre, and Anu Rao\. “R&D/);
    const bib = cite.bibtex(work);
    expect(bib).toContain("title = {{R\\&D at 100\\% \\{fast\\}}}");
    expect(bib).toContain("@article{muller2020fast,");
    expect(bib).toContain("pages = {10--20}");
    expect(cite.apa({ title: "No author", authors: [], url: "https://x.example" })).toBe(
      "No author. (n.d.). https://x.example",
    );
  });

  it("searches both services, joins the same paper once and keeps a late reprint apart", async () => {
    const authors = [{ given: "Ashish", family: "Vaswani" }];
    const item = (DOI: string, year: number, more = {}) => ({
      DOI,
      title: ["Attention Is All You Need"],
      author: authors,
      issued: { "date-parts": [[year]] },
      type: "journal-article",
      ...more,
    });
    const crossref = (items: Result[]) => ({ message: { "total-results": items.length, items } });
    const reprint = item("10.65215/late", 2025, { "is-referenced-by-count": 29 });
    const w = world([
      ["export.arxiv.org", F["arxiv-one"]],
      ["crossref.org/works?", crossref([reprint])],
    ]);
    const got = await run({ action: "search", query: "attention is all you need" }, w.ctx);
    expect(got.papers.map((row: Result) => row.year)).toEqual([2017, 2025]);
    expect(decodeURIComponent(w.calls[0]!.url)).toContain('ti:"attention is all you need"');
    // By title: the arXiv paper is meant, and the reprint's DOI is not put on it.
    const made = await run(
      { action: "cite", query: "Attention Is All You Need", style: "apa" },
      w.ctx,
    );
    expect(made.answer).toContain("(2017)");
    expect(made.answer).not.toContain("late (2017)");
    expect(made.sameTitle).toMatchObject([{ year: 2025 }]);
    // The journal version of the same year range leads, with the preprint's abstract and PDF.
    const w2 = world([
      ["export.arxiv.org", F["arxiv-one"]],
      [
        "crossref.org/works?",
        crossref([item("10.1/real", 2018, { "container-title": ["J. Tests"] })]),
      ],
    ]);
    const joined = await run({ action: "search", query: "attention is all you need" }, w2.ctx);
    expect(joined.papers).toHaveLength(1);
    expect(joined.papers[0]).toMatchObject({
      year: 2018,
      venue: "J. Tests",
      doi: "10.1/real",
      arxivId: "1706.03762",
    });
    expect(joined.papers[0].abstract).toMatch(/dominant/);
  });

  it("does not pass off a distant title as the paper asked for", async () => {
    const w = world([
      ["export.arxiv.org", F["arxiv-list"]],
      ["crossref.org/works?", F["crossref-search"]],
    ]);
    const got = await run({ action: "paper", query: "purple submarine theorem of cheese" }, w.ctx);
    expect(got).toMatchObject({ ok: false, notFound: true });
    expect(got.suggestions.length).toBeGreaterThan(0);
  });

  it("answers when one service is silent, and says which", async () => {
    const w = world([
      ["export.arxiv.org", F["arxiv-list"]],
      ["crossref.org", () => new Response("", { status: 429 })],
    ]);
    const got = await run({ action: "search", query: "retrieval augmented generation" }, w.ctx);
    expect(got).toMatchObject({ ok: true, count: 2 });
    expect(got.note).toBe("No answer from Crossref.");
    expect(got.answer).not.toMatch(/&amp;|<\w/);
  });

  it("asks OpenAlex only with a saved key", async () => {
    const without = world([]);
    expect(
      await run({ action: "search", query: "x", source: "openalex" }, without.ctx),
    ).toMatchObject({ ok: false, needsKey: true });
    const asked: Result[] = [];
    const w = world([["export.arxiv.org", EMPTY]], {
      secrets: {
        has: () => true,
        fetch: async (id: string, url: string, options: Result) => {
          asked.push({ id, url, options });
          return {
            ok: true,
            text: JSON.stringify({
              results: [
                {
                  display_name: "Deep learning",
                  doi: "https://doi.org/10.1038/nature14539",
                  publication_year: 2015,
                  authorships: [{ author: { display_name: "Yann LeCun" } }],
                  cited_by_count: 9,
                  abstract_inverted_index: { learning: [1], Deep: [0], works: [2] },
                },
              ],
            }),
          };
        },
      },
    });
    const got = await run({ action: "search", query: "deep learning" }, w.ctx);
    expect(got.papers[0]).toMatchObject({
      source: "openalex",
      abstract: "Deep learning works",
      doi: "10.1038/nature14539",
    });
    expect(asked[0]).toMatchObject({ id: "openalex.key", options: { prefix: "Bearer" } });
    expect(asked[0].url).not.toMatch(/key/);
  });

  it("shows the newest papers of a category within the days asked", async () => {
    const w = world([["export.arxiv.org", F["arxiv-one"]]]);
    const got = await run({ action: "recent_in_topic", topic: "cs.CL" }, w.ctx);
    expect(got.count).toBe(1);
    expect(decodeURIComponent(w.calls[0]!.url)).toMatch(
      /search_query=cat:cs\.CL&sortBy=submittedDate/,
    );
    const none = await run({ action: "recent_in_topic", topic: "cs.CL", days: 7 }, w.ctx);
    expect(none.answer).toMatch(
      /no paper about cs\.CL from the last 7 days\. The newest is from 2017-06-12/,
    );
  });

  it("makes BibTeX for several papers with their own keys, and names what it missed", async () => {
    const w = world([
      ["id_list=1706.03762", F["arxiv-one"]],
      ["id_list=9999.99999", EMPTY],
      ["crossref.org/works/10.1038", F["crossref-nature"]],
    ]);
    const got = await run(
      { action: "bibtex", query: "1706.03762, 10.1038/nature14539 9999.99999" },
      w.ctx,
    );
    expect(got.keys).toEqual(["vaswani2017attention", "lecun2015deep"]);
    expect(got.missed).toMatchObject([{ asked: "9999.99999" }]);
  });

  it("saves a PDF only from arXiv, and only through the Downloads Manager", async () => {
    const asked: Result[] = [];
    let answer: Result = { ok: true, id: "dl-1", status: "downloading" };
    const w = world(
      [
        ["export.arxiv.org", F["arxiv-one"]],
        ["crossref.org/works/", F["crossref-nature"]],
      ],
      {
        invoke: async (id: string, args: Result) => {
          asked.push({ id, args });
          return answer;
        },
      },
    );
    expect(await run({ action: "save_pdf", query: "1706.03762" }, w.ctx)).toMatchObject({
      ok: true,
      name: "vaswani2017attention-1706.03762.pdf",
    });
    expect(asked).toEqual([
      {
        id: "tools/network/downloads#add",
        args: {
          url: "https://arxiv.org/pdf/1706.03762",
          name: "vaswani2017attention-1706.03762.pdf",
        },
      },
    ]);
    answer = { ok: false, error: "You said no." };
    expect((await run({ action: "save_pdf", query: "1706.03762" }, w.ctx)).error).toBe(
      "Nothing was saved: You said no.",
    );
    expect((await run({ action: "save_pdf", query: "10.1038/nature14539" }, w.ctx)).error).toMatch(
      /only from arXiv/,
    );
    expect(asked).toHaveLength(2);
  });
});

describe("Books & Shows", () => {
  const { run } = kit(IDS.books);

  it("checks an ISBN on the PC before asking anyone", async () => {
    const { readIsbn } = lib("tools/knowledge/books-shows/lib/isbn.cjs");
    expect(readIsbn("0-14-032872-6")).toEqual({
      ok: true,
      isbn10: "0140328726",
      isbn13: "9780140328721",
    });
    expect(readIsbn("ISBN 978-0-14-032872-1").isbn13).toBe("9780140328721");
    expect(readIsbn("080442957X").ok).toBe(true);
    const w = world([]);
    for (const [bad, why] of [
      ["9780140328722", /check digit/],
      ["8901234567894", /product barcode/],
      ["12345", /10 or 13 digits/],
    ] as const)
      expect((await run({ action: "book_by_isbn", isbn: bad }, w.ctx)).error).toMatch(why);
    expect(w.calls).toHaveLength(0);
  });

  it("finds books by words, ISBN and author", async () => {
    const w = world([
      ["openlibrary.org/isbn/9780140328721", F["ol-isbn"]],
      ["q=isbn:9780140328721", F["ol-by-isbn"]],
      ["author=", F["ol-author"]],
      ["search.json", F["ol-search"]],
    ]);
    const search = await run({ action: "book_search", query: "godan premchand" }, w.ctx);
    expect(search.books[0]).toMatchObject({ title: "Godan", authors: ["Premchand"] });
    const book = await run({ action: "book_search", query: "0140328726" }, w.ctx);
    expect(book.answer).toBe(
      "ISBN 9780140328721: Fantastic Mr. Fox by Roald Dahl, Puffin, October 1, 1988, 96 pages. First published in 1970.",
    );
    const author = await run({ action: "author_books", author: "Premchand" }, w.ctx);
    expect(author.matchedAuthors).toEqual(["Munshi Premchand"]);
    expect(author.answer).toMatch(/473 titles in all/);
    const none = await run(
      { action: "book_by_isbn", isbn: "9780306406157" },
      world([["search.json", { docs: [] }]]).ctx,
    );
    expect(none.error).toMatch(/valid ISBN, but Open Library does not know/);
  });

  it("finds a show and its episodes, and says films are not covered", async () => {
    const w = world([
      ["/search/shows?q=Panchayat", F["tv-search"]],
      ["/search/shows", []],
      ["singlesearch/shows?q=Panchayat", F["tv-episodes"]],
    ]);
    const show = await run({ action: "show_search", query: "Panchayat" }, w.ctx);
    expect(show.shows[0]).toMatchObject({
      title: "Panchayat",
      language: "Hindi",
      on: "Prime Video",
    });
    expect(show.shows[0].summary).not.toMatch(/</);
    expect((await run({ action: "show_search", query: "Sholay" }, w.ctx)).answer).toMatch(
      /Films are not covered/,
    );
    const one = await run({ action: "show_episodes", show: "Panchayat", season: 1 }, w.ctx);
    expect(one).toMatchObject({ season: 1, seasons: [1, 2], count: 8 });
    expect((await run({ action: "show_episodes", show: "Panchayat" }, w.ctx)).season).toBe(2);
    expect(
      (await run({ action: "show_episodes", show: "Panchayat", season: 9 }, w.ctx)).error,
    ).toMatch(/has seasons 1 to 2/);
    expect((await run({ action: "show_episodes", show: "zzz" }, w.ctx)).error).toMatch(
      /no show called "zzz"/,
    );
  });

  it("gives the next episode in the owner's time zone, and never a past one as next", async () => {
    const body = (airstamp: string, status = "Running") => ({
      name: "Night Show",
      status,
      url: "https://www.tvmaze.com/shows/1",
      network: { name: "HBO" },
      _embedded: {
        nextepisode: {
          name: "Late",
          season: 2,
          number: 3,
          airdate: "2026-12-26",
          airtime: "21:00",
          airstamp,
        },
      },
    });
    // 21:00 in New York on the 26th is 07:30 on the 27th in India.
    const w = world([["singlesearch", body("2026-12-27T02:00:00+00:00")]]);
    const got = await run({ action: "next_episode", show: "night show" }, w.ctx);
    expect(got.next).toMatchObject({
      code: "S02E03",
      date: "2026-12-27",
      time: "07:30",
      daysLeft: 2,
    });
    expect(got.answer).toContain("on 2026-12-27 at 07:30 your time (in 2 days), on HBO");
    const past = await run(
      { action: "next_episode", show: "night show" },
      world([["singlesearch", body("2026-12-20T02:00:00+00:00")]]).ctx,
    );
    expect(past.next).toBeNull();
    expect(past.answer).toMatch(/No date for the next episode/);
    const ended = await run(
      { action: "next_episode", show: "x" },
      world([["singlesearch", { name: "Old", status: "Ended", ended: "2020-01-01" }]]).ctx,
    );
    expect(ended.answer).toMatch(/has ended \(2020-01-01\)/);
  });

  it("groups the day's episodes by show, and calls the schedule best effort", async () => {
    const w = world([
      ["/schedule/web?country=IN", F["tv-web"]],
      ["/schedule/web?country=&", F["tv-web"]],
      ["/schedule?country=IN", []],
    ]);
    const got = await run({ action: "tv_schedule" }, w.ctx);
    expect(got).toMatchObject({ country: "IN", date: "2026-12-25", timeZone: "Asia/Kolkata" });
    expect(new Set(got.shows.map((row: Result) => row.url)).size).toBe(got.shows.length);
    const beat = got.shows.find((row: Result) => row.show === "Heart Beat");
    expect(beat).toMatchObject({ on: "JioHotstar", kind: "streaming" });
    expect(new Set(beat.episodes.map((row: Result) => row.code)).size).toBe(beat.episodes.length);
    expect(got.answer).toMatch(/many channels, Indian ones above all, are missing/);
    expect(w.calls.every((call) => call.url.includes("2026-12-25"))).toBe(true);
    expect((await run({ action: "tv_schedule", date: "2026-02-30" }, w.ctx)).error).toMatch(
      /YYYY-MM-DD/,
    );
    expect((await run({ action: "tv_schedule", country: "India" }, w.ctx)).error).toMatch(
      /two letters/,
    );
  });

  it("keeps the reading list on this PC: add, change, filter, remove", async () => {
    const w = world([]);
    const file = path.join(tmp, "config", "reading-list.json");
    expect((await run({ action: "list" }, w.ctx)).answer).toMatch(/list is empty/);
    expect(
      await run({ action: "list_add", title: "  गोदान ", by: "Munshi Premchand" }, w.ctx),
    ).toMatchObject({ ok: true, count: 1, item: { title: "गोदान", kind: "book", status: "want" } });
    await run({ action: "list_add", title: "Panchayat", kind: "show", status: "now" }, w.ctx);
    await run({ action: "list_add", title: "Panchayat", kind: "film" }, w.ctx);
    expect(await run({ action: "list_add", title: "गोदान" }, w.ctx)).toMatchObject({
      changed: false,
      count: 3,
    });
    expect((await run({ action: "list_add", title: "गोदान", status: "done" }, w.ctx)).answer).toBe(
      "Updated: गोदान by Munshi Premchand (read).",
    );
    expect((await run({ action: "list", kind: "show" }, w.ctx)).answer).toBe(
      "On your list: Panchayat (watching).",
    );
    expect((await run({ action: "list_remove", title: "panchayat" }, w.ctx)).error).toMatch(
      /More than one title fits/,
    );
    expect(
      await run({ action: "list_remove", title: "panchayat", kind: "film" }, w.ctx),
    ).toMatchObject({ ok: true, count: 2 });
    expect((await run({ action: "list_remove", title: "Nirmala" }, w.ctx)).error).toMatch(
      /is not on your list/,
    );
    expect(JSON.parse(fs.readFileSync(file, "utf8")).items).toHaveLength(2);
    expect(w.calls).toHaveLength(0);
    // A damaged file is left alone.
    fs.writeFileSync(file, "{ broken");
    expect((await run({ action: "list_add", title: "New" }, w.ctx)).error).toMatch(
      /damaged, so FRIDAY left it as it is/,
    );
    expect(fs.readFileSync(file, "utf8")).toBe("{ broken");
    expect((await run({ action: "list_add", title: "New" }, { deps: w.ctx.deps })).error).toMatch(
      /No FRIDAY folder/,
    );
  });
});

describe("answers that must not mislead", () => {
  const packages = kit(IDS.packages).run;
  const security = kit(IDS.security).run;

  it("takes the crate everybody uses over an unknown package of the same name", async () => {
    const w = world([
      ["pypi.org/pypi/serde/json", { info: { name: "serde", version: "0.9.0" }, urls: [] }],
      ["pypistats.org", { data: { last_week: 900, last_month: 4000 } }],
      [
        "crates.io/api/v1/crates/serde",
        {
          crate: {
            ...F["crates-serde"].crate,
            downloads: 900_000_000,
            recent_downloads: 90_000_000,
          },
        },
      ],
    ]);
    const got = await packages({ action: "latest", package: "serde" }, w.ctx);
    expect(got).toMatchObject({ ecosystem: "crates", alsoOn: ["pypi"] });
  });

  it("offers a choice of licences only for OR, not for the or in or-later", () => {
    const { explainLicence } = lib("tools/developer/package-lookup/lib/packages.cjs");
    const both = explainLicence("GPL-2.0-or-later AND MIT");
    expect(both.choice).toBe(false);
    expect(both.meaning).not.toContain("Pick one");
    for (const [name, kind] of [
      ["GNU GPLv2", "strong copyleft"],
      ["GNU General Public License v3 (GPLv3)", "strong copyleft"],
      ["GNU Lesser General Public License v3 (LGPLv3)", "weak copyleft"],
      ["GNU Affero General Public License v3", "network copyleft"],
      ["Mozilla Public License 2.0 (MPL 2.0)", "weak copyleft"],
    ])
      expect(explainLicence(name).parts[0].kind, name).toBe(kind);
  });

  it("reads a CVE number as it is spoken", async () => {
    const w = world([
      ["known_exploited_vulnerabilities.json", F["kev"]],
      ["api.first.org", { data: [] }],
    ]);
    for (const cve of ["cve 2021 44228", "CVE_2021_44228", "CVE–2021–44228", "cve-2021-44228"]) {
      const got = await security({ action: "exploit_likelihood", cve }, w.ctx);
      expect(got.scores, cve).toMatchObject([{ cve: "CVE-2021-44228" }]);
    }
  });

  it("reads a requirements.txt that PowerShell wrote (UTF-16)", async () => {
    fs.writeFileSync(
      path.join(tmp, "requirements.txt"),
      Buffer.from("\uFEFFjinja2==3.1.2\r\nidna==3.4\r\n", "utf16le"),
    );
    const w = world([["querybatch", { results: [{}, {}] }]]);
    expect(await security({ action: "scan_lockfile" }, w.ctx)).toMatchObject({
      ok: true,
      checked: 2,
      vulnerablePackages: 0,
    });
  });

  it("never reads a short answer of the service as an all-clear", async () => {
    fs.writeFileSync(path.join(tmp, "requirements.txt"), "jinja2==3.1.2\nidna==3.4\n");
    for (const answer of [{}, { results: [{}] }]) {
      const w = world([["querybatch", answer]]);
      expect(await security({ action: "scan_lockfile" }, w.ctx)).toMatchObject({
        ok: false,
        error: expect.stringMatching(/Nothing was decided/),
      });
    }
  });

  it("keeps the names of a file with a private extra index, and follows nested includes", () => {
    const { parseLockfile } = lib("tools/developer/security-advisories/lib/lockfiles.cjs");
    const corp = parseLockfile(
      "requirements.txt",
      "--extra-index-url https://pypi.corp.example/simple\nsecret-lib==1.0\n",
    );
    expect(corp).toMatchObject({ packages: [], skippedPrivate: 1 });
    const torch = parseLockfile(
      "requirements.txt",
      "--extra-index-url https://download.pytorch.org/whl/cu121\ntorch==2.3.0\n",
    );
    expect(torch.packages).toHaveLength(1);
    const files: Record<string, string> = {
      "reqs/dev.txt": "-r base.txt\n",
      "reqs/base.txt": "idna==3.4\n",
    };
    const nested = parseLockfile("requirements.txt", "-r reqs/dev.txt\n", {
      include: (file: string) => files[file.replaceAll("\\", "/")] ?? null,
    });
    expect(nested.packages).toMatchObject([{ name: "idna" }]);
    expect(nested.notes).toEqual([]);
  });

  it("reads an arXiv number as arXiv prints it on the page", () => {
    const { readId } = lib("tools/knowledge/papers/lib/papers.cjs");
    expect(readId("arXiv:1706.03762v5 [cs.CL] 6 Dec 2017")).toEqual({ arxivId: "1706.03762v5" });
    expect(readId("arXiv:1706.03762 [cs.CL]")).toEqual({ arxivId: "1706.03762" });
  });

  it("drops characters that turn or hide text", () => {
    expect(api.plainText("safe\u202Egnp.exe\u200B ok\u0007")).toBe("safegnp.exe ok");
    // The joiners of Indian scripts stay.
    expect(api.plainText("क्\u200Dष")).toBe("क्\u200Dष");
  });
});
