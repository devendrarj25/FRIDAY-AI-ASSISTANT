/**
 * scripts/ensure-gpu-driver.cjs: the NVIDIA display-driver install of setup. Every probe is injected (plan row, facts,
 * lookup, download, signature, installer, ledger); nothing here touches a real GPU, Windows, or the network.
 */
import { describe, expect, it } from "vitest";
import { createRequire } from "node:module";
import { mkdtempSync, existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const require_ = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "../..");
const m = require_(path.join(root, "scripts/ensure-gpu-driver.cjs"));
const read = (f: string) => readFileSync(path.join(root, f), "utf8");

const XML =
  '<?xml version="1.0"?><LookupValueSearch><LookupValues>' +
  '<LookupValue ParentID="127"><Name>NVIDIA GeForce RTX 4060</Name><Value>1023</Value></LookupValue>' +
  '<LookupValue ParentID="129"><Name>NVIDIA GeForce RTX 4060 Laptop GPU</Name><Value>1007</Value></LookupValue>' +
  "</LookupValues></LookupValueSearch>";
const answer = (
  version = "581.15",
  url = "https://us.download.nvidia.com/Windows/581.15/581.15-desktop-win10-win11-64bit-international-dch-whql.exe",
) =>
  JSON.stringify({
    IDS: [
      {
        downloadInfo: {
          Success: "1",
          Version: version,
          DownloadURL: url,
          DownloadURLFileSize: "900 MB",
          Name: "GeForce Game Ready Driver",
        },
      },
    ],
  });

const row = (over: any = {}) => ({
  id: "gpu-driver",
  vendor: "nvidia",
  card: "NVIDIA GeForce RTX 4060",
  state: "below-floor",
  installed: "528.02",
  floor: "570.65",
  url: "https://www.nvidia.com/Download/index.aspx",
  oemProtected: false,
  ...over,
});

function harness(over: any = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "gpu-driver-test-"));
  const calls: any = {
    runs: [],
    downloads: [],
    forgot: 0,
    ledger: [],
    logs: [] as string[],
    fetched: [] as string[],
  };
  const files = new Set<string>();
  const rowNow = "row" in over ? over.row : row();
  const deps: any = {
    platform: "win32",
    env: { SystemRoot: "C:\\Windows" },
    root: dir,
    admin: true,
    log: (l: string) => calls.logs.push(l),
    plan: async () => ({
      row: rowNow,
      facts: over.facts ?? { network: { online: true, metered: false } },
    }),
    replan: async () => over.after ?? { ...rowNow, state: "ok", installed: "581.15" },
    fetchText: async (url: string) => {
      calls.fetched.push(url);
      if (over.fetchError) throw new Error(over.fetchError);
      return url.includes("lookupValueSearch") ? (over.xml ?? XML) : (over.json ?? answer());
    },
    restorePoint: () => over.restore ?? { ok: true, why: "" },
    download: (url: string, out: string) => {
      calls.downloads.push(url);
      return over.download ?? true;
    },
    signature: () =>
      over.sig ?? { status: "Valid", subject: "CN=NVIDIA Corporation, O=NVIDIA Corporation, C=US" },
    extractor: () => over.extractor ?? "",
    exists: (p: string) => files.has(p),
    run: (file: string, args: string[]) => {
      calls.runs.push([path.basename(file), ...args]);
      return typeof over.exit === "function" ? over.exit(file, args) : (over.exit ?? 0);
    },
    forget: () => {
      calls.forgot += 1;
    },
    ledger: {
      setItem: (id: string, p: any) => calls.ledger.push([id, p.state]),
      recordInventory: () => true,
    },
    now: () => new Date("2026-12-06T00:00:00Z"),
  };
  return { deps, calls, dir, files };
}

describe("lookup parsing", () => {
  it("matches the card by exact name, never by guess", () => {
    const products = m.parseProducts(XML);
    expect(m.findProduct(products, "NVIDIA GeForce RTX 4060")).toMatchObject({
      id: "1023",
      series: "127",
    });
    expect(m.findProduct(products, "GeForce RTX 4060 Laptop GPU")).toMatchObject({ id: "1007" });
    expect(m.findProduct(products, "NVIDIA GeForce RTX 4070")).toBeNull();
  });
  it("reads the driver answer and refuses a malformed one", () => {
    expect(m.parseDriverAnswer(answer())).toMatchObject({ version: "581.15", bytes: 900 });
    expect(m.parseDriverAnswer("{}")).toBeNull();
    expect(m.parseDriverAnswer(answer("x"))).toBeNull();
  });
  it("accepts only https downloads from nvidia.com hosts", () => {
    const ok = (u: string) => m.httpsHostOk(u, (h: string) => /(^|\.)nvidia\.com$/i.test(h));
    expect(ok("https://us.download.nvidia.com/a.exe")).toBe(true);
    expect(ok("http://us.download.nvidia.com/a.exe")).toBe(false);
    expect(ok("https://evilnvidia.com/a.exe")).toBe(false);
    expect(ok("https://nvidia.com.evil.io/a.exe")).toBe(false);
  });
  it("passes only a Valid signature by NVIDIA Corporation", () => {
    expect(
      m.signatureVerdict({
        status: "Valid",
        subject: "CN=NVIDIA Corporation, O=NVIDIA Corporation",
      }).ok,
    ).toBe(true);
    expect(
      m.signatureVerdict({ status: "HashMismatch", subject: "CN=NVIDIA Corporation" }).ok,
    ).toBe(false);
    expect(m.signatureVerdict({ status: "Valid", subject: "CN=Somebody Else" }).ok).toBe(false);
  });
});

describe("ensureGpuDriver", () => {
  it("installs silently, forgets the PC record, records the ledger and says nothing is wrong", async () => {
    const h = harness();
    const r = await m.ensureGpuDriver(h.deps);
    expect(r).toMatchObject({ outcome: "installed", exit: 0 });
    expect(h.calls.downloads).toHaveLength(1);
    expect(h.calls.runs[0].slice(1)).toEqual(["-s", "-noreboot", "-noeula", "-nofinish"]);
    expect(h.calls.runs.flat().join(" ")).not.toMatch(/-clean|GeForce Experience/i);
    expect(h.calls.forgot).toBe(1);
    expect(h.calls.ledger.map((x: any) => x[1])).toEqual(["installing", "verified"]);
    expect(h.calls.logs.join("\n")).toMatch(/restore point/i);
  });
  it("uses the display-driver component when an extractor exists, and falls back to the plain switches", async () => {
    const h = harness({
      extractor: "/opt/7z.exe",
      exit: (f: string) => (/setup\.exe$/.test(f) ? 5 : 0),
    });
    h.files.add(path.join(h.dir, "x", "setup.exe"));
    const r = await m.ensureGpuDriver({ ...h.deps, exists: () => true });
    expect(r.outcome).toBe("installed");
    const names = h.calls.runs.map((c: string[]) => c[0]);
    expect(names[0]).toBe("7z.exe");
    expect(h.calls.runs[1]).toContain("Display.Driver");
    expect(names[names.length - 1]).toMatch(/\.exe$/);
    expect(h.calls.runs[h.calls.runs.length - 1]).toContain("-nofinish");
  });
  it("exit 3010 or 1 means a restart: marker written, never forced", async () => {
    for (const code of [1, 3010]) {
      const h = harness({ exit: code });
      const r = await m.ensureGpuDriver(h.deps);
      expect(r).toMatchObject({ outcome: "reboot-required", exit: 10 });
      const marker = JSON.parse(readFileSync(path.join(h.dir, "runtime", m.RESUME_FILE), "utf8"));
      expect(marker).toMatchObject({
        kind: "gpu-driver-resume",
        vendor: "nvidia",
        target: "581.15",
        exitCode: code,
      });
      expect(h.calls.ledger.at(-1)[1]).toBe("reboot-required");
    }
  });
  it("1638 (a newer one is present) is success", async () => {
    const h = harness({ exit: 1638 });
    expect((await m.ensureGpuDriver(h.deps)).outcome).toBe("installed");
  });
  it("a failed installer is a notice with the cause and the vendor page, not a throw", async () => {
    const h = harness({ exit: 9 });
    const r = await m.ensureGpuDriver(h.deps);
    expect(r.exit).toBe(20);
    expect(r.line).toMatch(/answered 9.*nvidia\.com\/Download/s);
    expect(h.calls.forgot).toBe(0);
  });
  it("a code 0 with the old driver still reported asks for a restart instead of claiming success", async () => {
    const h = harness({ after: row() });
    const r = await m.ensureGpuDriver(h.deps);
    expect(r).toMatchObject({ outcome: "reboot-required", exit: 10 });
  });
  it.each([
    ["an OEM laptop driver", { row: row({ oemProtected: true }) }, /PC maker/],
    ["a standard user", { __admin: false }, /administrator/],
    ["an offline PC", { facts: { network: { online: false } } }, /offline/],
    ["a metered line", { facts: { network: { online: true, metered: true } } }, /metered/],
  ])("%s: notice only, nothing downloaded or run", async (_n, over: any, re) => {
    const h = harness(over);
    if (over.__admin === false) h.deps.admin = false;
    const r = await m.ensureGpuDriver(h.deps);
    expect(r.exit).toBe(20);
    expect(r.line).toMatch(re);
    expect(h.calls.downloads).toHaveLength(0);
    expect(h.calls.runs).toHaveLength(0);
  });
  it("does nothing for AMD, Intel, an ok driver, an unreadable version and non-Windows", async () => {
    for (const over of [
      { row: row({ vendor: "amd" }) },
      { row: row({ vendor: "intel" }) },
      { row: row({ state: "ok" }) },
      { row: row({ state: "unmeasured" }) },
      { row: null },
    ]) {
      const h = harness(over);
      expect((await m.ensureGpuDriver(h.deps)).exit).toBe(0);
      expect(h.calls.runs).toHaveLength(0);
    }
    const h = harness();
    expect((await m.ensureGpuDriver({ ...h.deps, platform: "linux" })).outcome).toBe(
      "not-applicable",
    );
  });
  it("never installs on a bad signature, a foreign host, a lookup failure, an unlisted card or an older driver", async () => {
    const cases: any[] = [
      [{ sig: { status: "HashMismatch", subject: "CN=NVIDIA Corporation" } }, /signature/],
      [{ json: answer("581.15", "https://example.com/a.exe") }, /nvidia\.com host/],
      [{ fetchError: "ECONNRESET" }, /lookup service did not answer/],
      [{ xml: "<LookupValueSearch/>" }, /does not list/],
      [{ json: answer("560.00") }, /below the 570\.65 floor/],
      [{ row: row({ installed: "590.10", state: "below-floor" }) }, /no driver is downgraded/],
      [{ download: false }, /could not be downloaded/],
    ];
    for (const [over, re] of cases) {
      const h = harness(over);
      const r = await m.ensureGpuDriver(h.deps);
      expect(r.exit).toBe(20);
      expect(r.line).toMatch(re);
      expect(h.calls.runs).toHaveLength(0);
    }
  });
  it("continues when no restore point can be made and says so", async () => {
    const h = harness({ restore: { ok: false, why: "restore points are turned off" } });
    expect((await m.ensureGpuDriver(h.deps)).outcome).toBe("installed");
    expect(h.calls.logs.join("\n")).toMatch(
      /No restore point was made \(restore points are turned off\)/,
    );
  });
  it("clears the resume marker once the driver is active", async () => {
    const h = harness({ row: row({ state: "ok", installed: "581.15" }) });
    const fs = require_("node:fs");
    fs.mkdirSync(path.join(h.dir, "runtime"), { recursive: true });
    fs.writeFileSync(path.join(h.dir, "runtime", m.RESUME_FILE), "{}");
    const r = await m.ensureGpuDriver({ ...h.deps, exists: (p: string) => fs.existsSync(p) });
    expect(r.outcome).toBe("ok");
    expect(existsSync(path.join(h.dir, "runtime", m.RESUME_FILE))).toBe(false);
  });
});

describe("wiring", () => {
  it("setup calls the step once, from the Python stage, with the elevation answer and no forced restart", () => {
    const ps1 = read("scripts/setup-windows.ps1");
    expect(ps1.match(/ensure-gpu-driver\.cjs/g)).toHaveLength(2);
    expect(ps1).toMatch(/Write-Stage 4 'Python packages and runtimes'\r?\n {2}Install-GpuDriver/);
    expect(ps1).toContain("Set-RestartWanted 'the NVIDIA display driver'");
    expect(ps1).not.toMatch(/Restart-Computer/);
  });
  it("the plan row and Doctor point at the install for an NVIDIA PC only", () => {
    expect(read("electron/plan-platform.cjs")).toContain(
      "setup installs the NVIDIA driver from nvidia.com",
    );
    expect(read("scripts/check-environment.cjs")).toContain("ensure-gpu-driver.cjs");
  });
});
