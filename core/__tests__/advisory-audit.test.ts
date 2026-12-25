import { describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const require_ = createRequire(import.meta.url);
const audit = require_("../../scripts/advisory-audit.cjs") as {
  evaluate: (input: {
    npm: unknown;
    pip: unknown;
    allow: { active: Set<string> };
    nowMs: number;
  }) => { blocking: Array<{ id: string }>; inform: Array<{ id: string }> };
  loadAllow: (file: string, nowMs: number) => { active: Set<string>; ignored: unknown[] };
  npmReportProblem: (report: unknown) => string;
  pipReportProblem: (report: unknown) => string;
  auditWithRetry: (
    command: string,
    args: string[],
    problemOf: (report: unknown) => string,
    options: {
      attempts?: number;
      delayMs?: number;
      run: (
        command: string,
        args: string[],
      ) => { parsed: unknown; error?: string; stderr?: string };
      sleep: (ms: number) => void;
    },
  ) => { report: unknown; problem: string };
  deniedLicense: (expression: string) => boolean;
  loadLicenseAllow: (file: string, nowMs: number) => Set<string>;
  evaluateDiff: (input: { changes: unknown; allow: Set<string>; licenseAllow: Set<string> }) => {
    added: unknown[];
    removed: unknown[];
    blocking: Array<{ kind: string; id: string }>;
    inform: Array<{ kind: string; id: string }>;
  };
  compareEndpoint: (input: { repo: string; base: string; head: string }) => string;
  fetchCompare: (
    input: { repo: string; base: string; head: string },
    run: (
      command: string,
      args: string[],
    ) => { status: number; error?: string; stdout: string; stderr: string },
  ) => unknown[];
};

const NOW = Date.parse("2026-06-01T00:00:00.000Z");

function npmReport(severity: string, id: string) {
  return {
    vulnerabilities: {
      widget: {
        severity,
        via: [{ url: `https://github.com/advisories/${id}`, source: id }],
      },
    },
  };
}

describe("advisory audit policy", () => {
  it("blocks high, critical, and unknown severity, and only warns on moderate and low", () => {
    const allow = { active: new Set<string>() };
    const high = audit.evaluate({
      npm: npmReport("high", "GHSA-high"),
      pip: { dependencies: [] },
      allow,
      nowMs: NOW,
    });
    expect(high.blocking.map((row) => row.id)).toEqual(["GHSA-high"]);
    expect(high.inform).toEqual([]);

    const critical = audit.evaluate({
      npm: npmReport("critical", "GHSA-crit"),
      pip: { dependencies: [] },
      allow,
      nowMs: NOW,
    });
    expect(critical.blocking).toHaveLength(1);

    const unknown = audit.evaluate({
      npm: { vulnerabilities: {} },
      pip: { dependencies: [{ name: "demo", vulns: [{ id: "PYSEC-1" }] }] },
      allow,
      nowMs: NOW,
    });
    expect(unknown.blocking.map((row) => row.id)).toEqual(["PYSEC-1"]);

    const moderate = audit.evaluate({
      npm: npmReport("moderate", "GHSA-mod"),
      pip: { dependencies: [] },
      allow,
      nowMs: NOW,
    });
    expect(moderate.blocking).toEqual([]);
    expect(moderate.inform.map((row) => row.id)).toEqual(["GHSA-mod"]);
  });

  it("honours an allow-list entry only while its expiry is ahead of the injected clock", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-advisory-"));
    const file = path.join(dir, "allow.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        entries: [
          {
            id: "GHSA-waived",
            expires: "2026-07-01T00:00:00.000Z",
            reason: "upstream fix pending",
          },
          { id: "GHSA-bad" },
        ],
      }),
    );
    const open = audit.loadAllow(file, Date.parse("2026-06-15T00:00:00.000Z"));
    expect([...open.active]).toEqual(["GHSA-waived"]);
    expect(open.ignored).toHaveLength(1);
    const closed = audit.loadAllow(file, Date.parse("2026-07-01T00:00:00.000Z"));
    expect([...closed.active]).toEqual([]);

    const waived = audit.evaluate({
      npm: npmReport("high", "GHSA-waived"),
      pip: { dependencies: [] },
      allow: open,
      nowMs: Date.parse("2026-06-15T00:00:00.000Z"),
    });
    expect(waived.blocking).toEqual([]);
    const expired = audit.evaluate({
      npm: npmReport("high", "GHSA-waived"),
      pip: { dependencies: [] },
      allow: closed,
      nowMs: Date.parse("2026-07-01T00:00:00.000Z"),
    });
    expect(expired.blocking.map((row) => row.id)).toEqual(["GHSA-waived"]);
  });

  it("exits 0 for a fixture with only a moderate advisory and 1 when that advisory is high", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-advisory-cli-"));
    const allow = path.join(dir, "allow.json");
    const npmFile = path.join(dir, "npm.json");
    const pipFile = path.join(dir, "pip.json");
    fs.writeFileSync(allow, JSON.stringify({ entries: [] }));
    fs.writeFileSync(pipFile, JSON.stringify({ dependencies: [] }));
    fs.writeFileSync(npmFile, JSON.stringify(npmReport("moderate", "GHSA-mod")));
    const warn = spawnSync(
      process.execPath,
      [
        "scripts/advisory-audit.cjs",
        "--allow",
        allow,
        "--npm-json",
        npmFile,
        "--pip-json",
        pipFile,
        "--now",
        "2026-06-01T00:00:00.000Z",
      ],
      { cwd: path.resolve(__dirname, "../.."), encoding: "utf8" },
    );
    expect(warn.status).toBe(0);
    expect(warn.stdout).toContain("::warning");
    expect(warn.stdout).toContain("0 blocking, 1 informational");

    fs.writeFileSync(npmFile, JSON.stringify(npmReport("high", "GHSA-high")));
    const block = spawnSync(
      process.execPath,
      [
        "scripts/advisory-audit.cjs",
        "--allow",
        allow,
        "--npm-json",
        npmFile,
        "--pip-json",
        pipFile,
        "--now",
        "2026-06-01T00:00:00.000Z",
      ],
      { cwd: path.resolve(__dirname, "../.."), encoding: "utf8" },
    );
    expect(block.status).toBe(1);
    expect(block.stderr).toContain("::error");
    expect(block.stdout).toContain("1 blocking, 0 informational");

    const reportOnly = spawnSync(
      process.execPath,
      [
        "scripts/advisory-audit.cjs",
        "--report-only",
        "--allow",
        allow,
        "--npm-json",
        npmFile,
        "--pip-json",
        pipFile,
        "--now",
        "2026-06-01T00:00:00.000Z",
      ],
      { cwd: path.resolve(__dirname, "../.."), encoding: "utf8" },
    );
    expect(reportOnly.status).toBe(0);
    expect(reportOnly.stdout).toContain("1 blocking, 0 informational");
  });
});

describe("an audit that could not run never reads as clean", () => {
  it("rejects npm's error object and a report without the vulnerabilities table", () => {
    expect(audit.npmReportProblem(null)).toContain("did not return JSON");
    expect(
      audit.npmReportProblem({ message: "request failed", error: { code: "ENOTFOUND" } }),
    ).toContain("ENOTFOUND");
    expect(audit.npmReportProblem({ auditReportVersion: 2 })).toContain("no vulnerabilities");
    expect(audit.npmReportProblem({ vulnerabilities: {} })).toBe("");
    expect(audit.npmReportProblem(npmReport("high", "GHSA-high"))).toBe("");
  });

  it("rejects a pip-audit result without a dependency list", () => {
    expect(audit.pipReportProblem(null)).toContain("did not return JSON");
    expect(audit.pipReportProblem({})).toContain("no dependencies");
    expect(audit.pipReportProblem({ dependencies: [] })).toBe("");
  });

  it("retries a failed run with a growing pause, then fails closed with the reason", () => {
    const pauses: number[] = [];
    let calls = 0;
    const failing = audit.auditWithRetry("npm", ["audit"], audit.npmReportProblem, {
      attempts: 3,
      delayMs: 10,
      run: () => {
        calls += 1;
        return { parsed: { error: { code: "ETIMEDOUT" } }, stderr: "network\nmore" };
      },
      sleep: (ms) => pauses.push(ms),
    });
    expect(calls).toBe(3);
    expect(pauses).toEqual([10, 20]);
    expect(failing.report).toBeNull();
    expect(failing.problem).toContain("ETIMEDOUT");
    expect(failing.problem).toContain("network");
  });

  it("stops at the first good report and never retries a real finding", () => {
    let calls = 0;
    const flaky = audit.auditWithRetry("npm", ["audit"], audit.npmReportProblem, {
      attempts: 3,
      delayMs: 1,
      run: () => {
        calls += 1;
        return { parsed: calls === 1 ? null : npmReport("high", "GHSA-high") };
      },
      sleep: () => undefined,
    });
    expect(calls).toBe(2);
    expect(flaky.problem).toBe("");
    expect(flaky.report).toEqual(npmReport("high", "GHSA-high"));
  });
});

describe("optional kernel packages are audited too", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const nowMs = Date.parse("2026-11-02T00:00:00Z");
  it("asks pip-audit about the startup list and the optional capability list", () => {
    const source = fs.readFileSync(path.join(root, "scripts", "advisory-audit.cjs"), "utf8");
    expect(source).toContain('"kernel/requirements.txt"');
    expect(source).toContain('"kernel/requirements-capabilities.txt"');
  });

  it("the advisories with no fixed version are listed with a reason and an expiry, and nothing else is", () => {
    const doc = JSON.parse(
      fs.readFileSync(path.join(root, "config", "advisory-allow.json"), "utf8"),
    ) as { entries: Array<{ id: string; expires: string; reason: string }> };
    expect(doc.entries.map((entry) => entry.id).sort()).toEqual([
      "CVE-2026-137940",
      "PYSEC-2026-311",
      "PYSEC-2026-3813",
      "PYSEC-2026-3814",
      "PYSEC-2026-3815",
      "PYSEC-2026-4403",
      "PYSEC-2026-4404",
      "PYSEC-2026-4405",
      "PYSEC-2026-4406",
    ]);
    for (const entry of doc.entries) {
      expect(Number.isFinite(Date.parse(entry.expires)), entry.id).toBe(true);
      // every entry is re-read before it expires: none may reach further than the chromadb ones (2027-02-01)
      expect(Date.parse(entry.expires), entry.id).toBeLessThanOrEqual(Date.parse("2027-02-01"));
    }
    // the four chromadb findings: no fixed release, and the Chroma server FRIDAY does not run
    for (const entry of doc.entries.filter((e) => e.id.startsWith("PYSEC-"))) {
      expect(entry.reason).toMatch(/Chroma server/);
      expect(entry.reason).toMatch(/PersistentClient/);
    }
    // the four orjson findings: newest release is the last affected one, reached only through chromadb
    for (const entry of doc.entries.filter((e) => /^PYSEC-2026-440[3-6]$/.test(e.id))) {
      expect(entry.reason).toMatch(/orjson/);
      expect(entry.reason).toMatch(/no fixed version/);
      expect(entry.reason).toMatch(/chromadb/);
    }
    // the Pillow ImageMath finding (CVE-2026-137940, alias GHSA-rr9w-vmjp-9cg9): no fixed release yet, and FRIDAY never calls ImageMath
    const pillow = doc.entries.filter((e) => e.id === "CVE-2026-137940");
    expect(pillow).toHaveLength(1);
    for (const entry of pillow) {
      expect(entry.reason).toMatch(/Pillow 13\.0\.0 is the newest release/);
      expect(entry.reason).toMatch(/never calls ImageMath/);
    }
    const kernelSources = fs
      .readdirSync(path.join(root, "kernel"), { recursive: true, encoding: "utf8" })
      .filter((rel) => rel.endsWith(".py") && !rel.split(/[\\/]/).includes("tests"));
    for (const rel of kernelSources) {
      expect(fs.readFileSync(path.join(root, "kernel", rel), "utf8"), rel).not.toMatch(/ImageMath/);
    }
    // node-tar is not listed any more: the override `tar@>=7.0.0 <8.0.2` moves electron-builder and node-gyp to tar 8
    expect(doc.entries.some((entry) => entry.id.startsWith("GHSA-"))).toBe(false);
  });

  it("with the real allow list and a fixed clock, the chromadb and orjson findings do not block and an unlisted one does", () => {
    const allow = audit.loadAllow(path.join(root, "config", "advisory-allow.json"), nowMs);
    const chroma = (id: string) => ({
      name: "chromadb",
      version: "1.5.9",
      vulns: [{ id, aliases: [] }],
    });
    const ok = audit.evaluate({
      npm: { vulnerabilities: {} },
      pip: {
        dependencies: [
          "PYSEC-2026-311",
          "PYSEC-2026-3813",
          "PYSEC-2026-3814",
          "PYSEC-2026-3815",
        ].map(chroma),
      },
      allow,
      nowMs,
    });
    expect(ok.blocking).toEqual([]);
    const orjson = audit.evaluate({
      npm: { vulnerabilities: {} },
      pip: {
        dependencies: [
          "PYSEC-2026-4403",
          "PYSEC-2026-4404",
          "PYSEC-2026-4405",
          "PYSEC-2026-4406",
        ].map((id) => ({ name: "orjson", version: "3.13.0", vulns: [{ id, aliases: [] }] })),
      },
      allow,
      nowMs,
    });
    expect(orjson.blocking).toEqual([]);
    const bad = audit.evaluate({
      npm: { vulnerabilities: {} },
      pip: { dependencies: [chroma("PYSEC-2026-9999")] },
      allow,
      nowMs,
    });
    expect(bad.blocking.map((row) => row.id)).toEqual(["PYSEC-2026-9999"]);
  });
});

describe("--diff: what a change adds to the dependency graph", () => {
  const root = path.resolve(import.meta.dirname, "../..");
  const input = { repo: "owner/repo", base: "a".repeat(40), head: "b".repeat(40) };
  const change = (extra: Record<string, unknown>) => ({
    change_type: "added",
    ecosystem: "npm",
    name: "widget",
    version: "1.0.0",
    license: "MIT",
    vulnerabilities: [],
    ...extra,
  });
  const ok = (body: unknown) => () => ({
    status: 0,
    stdout: JSON.stringify(body),
    stderr: "",
  });

  it("asks the compare endpoint for the base and head and nothing else", () => {
    expect(audit.compareEndpoint(input)).toBe(
      `repos/owner/repo/dependency-graph/compare/${input.base}...${input.head}`,
    );
    expect(() => audit.compareEndpoint({ ...input, head: "x/../y" })).toThrow(/--head/);
    expect(() => audit.compareEndpoint({ ...input, base: "-rf" })).toThrow(/--base/);
    expect(() => audit.compareEndpoint({ ...input, repo: "no-slash" })).toThrow(/--repo/);
  });

  it("passes a clean canned response and lists added and removed packages", () => {
    const body = [change({}), change({ change_type: "removed", name: "old" })];
    const rows = audit.fetchCompare(input, ok(body));
    const result = audit.evaluateDiff({
      changes: rows,
      allow: new Set(),
      licenseAllow: new Set(),
    });
    expect(result.added).toHaveLength(1);
    expect(result.removed).toHaveLength(1);
    expect(result.blocking).toEqual([]);
  });

  it("fails an added package with a high, critical, or unknown advisory unless it is allow-listed", () => {
    const vuln = (severity: string, id: string) => ({ severity, advisory_ghsa_id: id });
    for (const severity of ["high", "critical", "unknown"]) {
      const result = audit.evaluateDiff({
        changes: [change({ vulnerabilities: [vuln(severity, "GHSA-aaaa")] })],
        allow: new Set(),
        licenseAllow: new Set(),
      });
      expect(
        result.blocking.map((row) => row.id),
        severity,
      ).toEqual(["GHSA-aaaa"]);
    }
    const moderate = audit.evaluateDiff({
      changes: [change({ vulnerabilities: [vuln("moderate", "GHSA-bbbb")] })],
      allow: new Set(),
      licenseAllow: new Set(),
    });
    expect(moderate.blocking).toEqual([]);
    expect(moderate.inform.map((row) => row.id)).toContain("GHSA-bbbb");
    const listed = audit.evaluateDiff({
      changes: [change({ vulnerabilities: [vuln("high", "GHSA-aaaa")] })],
      allow: new Set(["GHSA-aaaa"]),
      licenseAllow: new Set(),
    });
    expect(listed.blocking).toEqual([]);
    const removedOnly = audit.evaluateDiff({
      changes: [change({ change_type: "removed", vulnerabilities: [vuln("high", "GHSA-cccc")] })],
      allow: new Set(),
      licenseAllow: new Set(),
    });
    expect(removedOnly.blocking).toEqual([]);
  });

  it("fails a GPL, AGPL, or LGPL licence class and reads an SPDX expression", () => {
    for (const license of [
      "GPL-3.0-only",
      "AGPL-3.0-or-later",
      "LGPL-2.1",
      "GPL-2.0 WITH Classpath-exception-2.0",
      "MIT AND GPL-3.0",
      "GNU Lesser General Public License v3",
    ]) {
      expect(audit.deniedLicense(license), license).toBe(true);
    }
    for (const license of [
      "MIT",
      "Apache-2.0",
      "MIT OR GPL-3.0",
      "(MIT OR Apache-2.0) AND BSD-3-Clause",
      "BSD-3-Clause",
      "",
    ]) {
      expect(audit.deniedLicense(license), license).toBe(false);
    }
    const denied = audit.evaluateDiff({
      changes: [change({ license: "LGPL-3.0", name: "lib" })],
      allow: new Set(),
      licenseAllow: new Set(),
    });
    expect(denied.blocking.map((row) => row.kind)).toEqual(["license"]);
    const excepted = audit.evaluateDiff({
      changes: [change({ license: "LGPL-3.0", name: "lib" })],
      allow: new Set(),
      licenseAllow: new Set(["npm:lib"]),
    });
    expect(excepted.blocking).toEqual([]);
  });

  it("honours a licence exception only with a reason and an unexpired date", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-license-allow-"));
    const file = path.join(dir, "allow.json");
    fs.writeFileSync(
      file,
      JSON.stringify({
        entries: [],
        licenseEntries: [
          { package: "Live", ecosystem: "npm", reason: "reviewed", expires: "2027-01-01" },
          { package: "stale", ecosystem: "npm", reason: "reviewed", expires: "2026-01-01" },
          { package: "noreason", ecosystem: "npm", expires: "2027-01-01" },
        ],
      }),
    );
    expect([...audit.loadLicenseAllow(file, NOW)]).toEqual(["npm:live"]);
    fs.rmSync(dir, { recursive: true, force: true });
    const real = audit.loadLicenseAllow(path.join(root, "config", "advisory-allow.json"), NOW);
    expect(real.size).toBe(0);
  });

  it("fails closed on a 403, a missing gh, bad JSON, and a body that is not a change list", () => {
    expect(() =>
      audit.fetchCompare(input, () => ({
        status: 1,
        stdout: "",
        stderr: "gh: Resource not accessible by integration (HTTP 403)",
      })),
    ).toThrow(/refused.*403/);
    expect(() =>
      audit.fetchCompare(input, () => ({
        status: 1,
        error: "spawn gh ENOENT",
        stdout: "",
        stderr: "",
      })),
    ).toThrow(/could not start gh/);
    expect(() =>
      audit.fetchCompare(input, () => ({ status: 0, stdout: "<html>", stderr: "" })),
    ).toThrow(/did not return JSON/);
    expect(() =>
      audit.fetchCompare(input, ok({ message: "Dependency graph is disabled" })),
    ).toThrow(/no change list: Dependency graph is disabled/);
  });

  describe("the command line", () => {
    const run = (args: string[]) =>
      spawnSync(process.execPath, [path.join(root, "scripts", "advisory-audit.cjs"), ...args], {
        encoding: "utf8",
        cwd: root,
      });
    const save = (body: unknown) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "friday-diff-cli-"));
      const file = path.join(dir, "compare.json");
      fs.writeFileSync(file, JSON.stringify(body));
      return { dir, file };
    };

    it("exits 0 on a clean response, 1 on a vulnerable or copyleft addition, 2 on an unusable response", () => {
      const clean = save([change({})]);
      const good = run(["--diff", "--compare-json", clean.file, "--now", "2026-06-01"]);
      expect(good.status, good.stderr).toBe(0);
      expect(good.stdout).toContain("added: npm widget@1.0.0 (MIT)");
      expect(good.stdout).toContain("dependency diff: 1 added, 0 removed, 0 blocking");

      const bad = save([
        change({ vulnerabilities: [{ severity: "critical", advisory_ghsa_id: "GHSA-zzzz" }] }),
      ]);
      const failed = run(["--diff", "--compare-json", bad.file]);
      expect(failed.status).toBe(1);
      expect(failed.stderr).toContain("::error title=dependency diff::critical");

      const gpl = save([change({ license: "AGPL-3.0" })]);
      expect(run(["--diff", "--compare-json", gpl.file]).status).toBe(1);

      const broken = save({ message: "Forbidden" });
      const refused = run(["--diff", "--compare-json", broken.file]);
      expect(refused.status).toBe(2);
      expect(refused.stderr).toContain("::error title=dependency diff::");

      const noRepo = run([
        "--diff",
        "--repo",
        "no-slash",
        "--base",
        "a".repeat(40),
        "--head",
        "b".repeat(40),
      ]);
      expect(noRepo.status).toBe(2);
      for (const item of [clean, bad, gpl, broken])
        fs.rmSync(item.dir, { recursive: true, force: true });
    });
  });
});
