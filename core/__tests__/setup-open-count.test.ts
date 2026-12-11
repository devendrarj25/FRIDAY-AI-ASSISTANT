/**
 * Step 11 of `npm run setup` says how many items are open and where they are listed. The count must equal the rows the
 * closing tables print: a required row that is not fine (NOTICE, or a blocker that stops setup), never a row that only warns
 * or is left out on purpose. Injected check rows, no machine, no network. Windows console: unverified.
 */
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const probes = require("../../scripts/doctor-probes.cjs");
const notices = require("../../scripts/setup-notices.cjs");
const categories = require("../../scripts/setup-categories.cjs");
const readiness = require("../../scripts/setup-readiness.cjs");

interface Row {
  name?: string;
  ok?: boolean;
  required?: boolean;
  warn?: boolean;
  info?: boolean;
  intentional?: boolean;
  found?: string;
  want?: string;
  fix?: string;
  state?: string;
  item?: string;
  next?: string;
}
const row = (o: Row): Row => ({
  name: "r",
  required: true,
  ok: true,
  found: "x",
  want: "y",
  fix: "npm run doctor",
  ...o,
});

/** What check-environment recordRowNotices records for the rows classifyChecks calls notices. */
const recorded = (checks: Row[]) =>
  probes.classifyChecks(checks).notices.map((c: Row) => ({
    id: probes.noticeIdOf(c),
    kind: "tool",
    label: c.name,
    reason: String(c.found),
    state: "notice",
    repair: c.fix,
    stage: categories.categoryOf(c),
  }));

const printedRows = (checks: Row[]) =>
  notices
    .resultModel({ notices: recorded(checks) })
    .reasons.filter((r: Row) => ["FAILED", "NEEDS YOU", "NOTICE"].includes(String(r.state)));

describe("the open count of step 11 equals the rows the closing tables list", () => {
  const checks = [
    row({ name: "Node", ok: true }),
    row({ name: "Git", ok: true }),
    row({ name: "ExifTool", ok: false, fix: "npm run setup:toolkit" }),
    row({ name: "PHP", ok: false, fix: "npm run setup:toolkit" }),
    // informational or differing rows are not open items
    row({ name: "Windows long paths", ok: false, required: false, warn: true }),
    row({ name: "Vulkan runtime", ok: false, required: false, warn: true }),
    row({ name: "Core", ok: false, intentional: true }),
    row({ name: "Wake word", ok: true, info: true }),
  ];

  it("counts exactly the NOTICE rows, and the same number of rows is printed", () => {
    const counts = probes.environmentCounts(checks);
    expect(counts.open).toBe(2);
    expect(printedRows(checks)).toHaveLength(counts.open);
    expect(probes.environmentSetupLine(counts)).toBe(
      `environment check: ${counts.ready} ready, 2 open; the open items are listed by step in the tables below`,
    );
  });

  it("names every open item with its command", () => {
    const rows = printedRows(checks);
    expect(rows.map((r: Row) => r.item).sort()).toEqual(["ExifTool", "PHP"]);
    for (const r of rows) expect(String(r.next)).toMatch(/\S/);
  });

  it("says none open (and promises no table) when nothing is open", () => {
    const clean = checks.filter((c) => c.ok || c.required === false || c.intentional);
    const counts = probes.environmentCounts(clean);
    expect(counts.open).toBe(0);
    expect(printedRows(clean)).toHaveLength(0);
    expect(probes.environmentSetupLine(counts)).toMatch(/none open$/);
    expect(probes.environmentSetupLine(counts)).not.toMatch(/listed by step/);
  });

  it("keeps the verdict: a notice never blocks the build, a required FAILED does", () => {
    const later = notices.resultModel({ notices: recorded(checks) }).reasons;
    expect(readiness.assess({ reasons: later }).ready).toBe(true);
    expect(
      readiness.assess({
        reasons: [{ state: "FAILED", item: "Node", cls: "required", next: "npm run setup" }],
      }).ready,
    ).toBe(false);
  });
});
