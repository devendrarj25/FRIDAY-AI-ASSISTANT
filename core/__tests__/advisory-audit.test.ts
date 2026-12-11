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
